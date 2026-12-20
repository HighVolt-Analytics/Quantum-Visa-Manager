import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { randomUUID } from 'node:crypto'
import sql from 'mssql'
import { calculateOpportunity } from '../../src/lib/v2/calculatorModel.js'
import { OpportunityAssessmentStore } from '../../src/lib/v2/opportunityAssessmentStore.js'

const connectionString = process.env.PHASE3_SQL_TEST_CONNECTION_STRING
const enabled = Boolean(connectionString)
test('Phase 3 SQL integration (isolated SQL Server required)', { skip: !enabled }, async (t) => {
  const pool = await new sql.ConnectionPool(connectionString).connect()
  const db = await pool.request().query('SELECT DB_NAME() AS name')
  assert.match(db.recordset[0].name, /phase3.*test|test.*phase3/i, 'database name must clearly identify an isolated Phase 3 test database')
  try {
    const migration = await readFile(new URL('../../sql/002_opportunity_assessments.sql', import.meta.url), 'utf8')
    for (const batch of migration.split(/^\s*GO\s*$/gim).map((part) => part.trim()).filter(Boolean)) await pool.request().batch(batch)
    await pool.request().query("DELETE dbo.opportunity_assessments WHERE company='Isolated SQL Test' OR company='x'")
    const adapter = { async query({ statements }) { const s=statements[0]; const req=pool.request(); for(const [k,v] of Object.entries(s.params||{})) req.input(k,v); const r=await req.batch(s.sql); return { rows:r.recordset||[] } } }
    const store = new OpportunityAssessmentStore(adapter)
    const key = () => randomUUID()
    const inputs = { country:'AU',currency:'AUD',invoices:1000,minutes:10,cost:4800,reduction:80,delay:3 }
    const snapshot = calculateOpportunity(inputs)
    const id = () => randomUUID()
    const emails = Array.from({length:25},(_,i)=>`phase3-${i}@example.test`)
    const rows = []
    const make = (email, idempotencyKey=key()) => ({ assessmentId:id(),idempotencyKey,fullName:'Phase3 Test',company:'Isolated SQL Test',workEmail:email,snapshot })
    const global = await Promise.all(emails.map(e=>store.create(make(e))))
    rows.push(...global.map(x=>x.row?.assessment_id).filter(Boolean))
    assert.equal(global.filter(x=>x.result==='accepted').length,20)
    assert.equal(global.filter(x=>x.result==='global_limit').length,5)
    await t.test('global quota serialized at 20',()=>assert.equal(global.filter(x=>x.result==='accepted').length,20))
    await pool.request().query("DELETE dbo.opportunity_assessments WHERE company='Isolated SQL Test'")
    const sameRecipient=await Promise.all(Array.from({length:8},()=>store.create(make('one@example.test',key()))))
    rows.push(...sameRecipient.map(x=>x.row?.assessment_id).filter(Boolean))
    assert.equal(sameRecipient.filter(x=>x.result==='accepted').length,3)
    await t.test('recipient quota serialized at 3',()=>assert.equal(sameRecipient.filter(x=>x.result==='accepted').length,3))
    const replayKey=key(); const first=await store.create(make('replay@example.test',replayKey)); rows.push(first.row.assessment_id)
    const replay=await store.create(make('replay@example.test',replayKey))
    assert.equal(replay.result,'duplicate'); assert.equal(replay.row.assessment_id,first.row.assessment_id)
    await t.test('application lock is used for daily create',async()=>assert.match((await readFile(new URL('../../src/lib/v2/opportunityAssessmentStore.js',import.meta.url),'utf8')),/sp_getapplock/))
    const claimedId=first.row.assessment_id
    const claims=await Promise.all(Array.from({length:8},()=>store.claim(claimedId,'customer')))
    assert.equal(claims.filter(Boolean).length,1)
    await t.test('notification claim is atomic',()=>assert.equal(claims.filter(Boolean).length,1))
    const rollback=pool.request(); await rollback.query("BEGIN TRY BEGIN TRANSACTION; INSERT dbo.opportunity_assessments (assessment_id,idempotency_key,full_name,company,work_email,recipient_hash,country,currency,model_version,pdf_template_version,snapshot_json) VALUES (NEWID(),NEWID(),'x','x','x@example.test',REPLICATE('a',64),'AU','AUD','v','ledgerline-assessment-v1','{}'); THROW 51000,'rollback-test',1; COMMIT; END TRY BEGIN CATCH IF @@TRANCOUNT>0 ROLLBACK; END CATCH;")
    await t.test('transaction rollback leaves no test row',async()=>{const r=await pool.request().query("SELECT COUNT(*) AS n FROM dbo.opportunity_assessments WHERE full_name='x' AND company='x'");assert.equal(r.recordset[0].n,0)})
  } finally { await pool.request().query("DELETE dbo.opportunity_assessments WHERE company='Isolated SQL Test' OR company='x'").catch(()=>{}); await pool.close() }
})
