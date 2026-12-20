import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { randomUUID } from 'node:crypto'
import sql from 'mssql'
import { calculateOpportunity } from '../../src/lib/v2/calculatorModel.js'
import { OpportunityAssessmentStore } from '../../src/lib/v2/opportunityAssessmentStore.js'
import { makeV2EnquiryNotificationHandler } from '../../src/lib/v2/handlers.js'
import { ASSESSMENT_PDF_TEMPLATE_VERSION } from '../../src/lib/v2/opportunityAssessmentPdf.js'

const connectionString = process.env.PHASE3_SQL_TEST_CONNECTION_STRING
const enabled = Boolean(connectionString)
test('Phase 3 SQL integration (isolated SQL Server required)', { skip: !enabled }, async (t) => {
  const adminString=connectionString.replace(/Database=[^;]+/i,'Database=master').replace(/Initial Catalog=[^;]+/i,'Initial Catalog=master')
  const admin=await new sql.ConnectionPool(adminString).connect()
  const dbName=`highvolt_phase3_test_${randomUUID().replaceAll('-','').slice(0,12)}`
  await admin.request().query(`CREATE DATABASE [${dbName}]`)
  const pool=await new sql.ConnectionPool(connectionString.replace(/Database=[^;]+/i,`Database=${dbName}`).replace(/Initial Catalog=[^;]+/i,`Initial Catalog=${dbName}`)).connect()
  try {
    const migration = await readFile(new URL('../../sql/002_opportunity_assessments.sql', import.meta.url), 'utf8')
    const batches=migration.split(/^\s*GO\s*$/gim).map((part) => part.trim()).filter(Boolean)
    for (const batch of batches) await pool.request().batch(batch)
    for (const batch of batches) await pool.request().batch(batch)
    await t.test('fresh database migration and idempotent rerun',async()=>{const r=await pool.request().query("SELECT OBJECT_ID('dbo.opportunity_assessments') a, OBJECT_ID('dbo.opportunity_pdf_generation_slots') b");assert.ok(r.recordset[0].a);assert.ok(r.recordset[0].b)})
    await pool.request().query("DELETE dbo.opportunity_assessments WHERE company='Isolated SQL Test' OR company='x'")
    const adapter = { async query({ statements }) { const s=statements[0]; const req=pool.request(); for(const [k,v] of Object.entries(s.params||{})) req.input(k,v); const r=await req.batch(s.sql); return { rows:r.recordset||[] } } }
    const store = new OpportunityAssessmentStore(adapter)
    const key = () => randomUUID()
    const inputs = { country:'AU',currency:'AUD',invoices:1000,minutes:10,cost:4800,reduction:80,delay:3 }
    const snapshot = { ...calculateOpportunity(inputs), reportTemplateVersion: ASSESSMENT_PDF_TEMPLATE_VERSION }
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
    await pool.request().query("DELETE dbo.opportunity_assessments WHERE company='Isolated SQL Test'")
    const globalBound=await Promise.all([store.create({...make('bound-a@example.test'),globalDailyLimit:1}),store.create({...make('bound-b@example.test'),globalDailyLimit:1})])
    assert.equal(globalBound.filter(x=>x.result==='accepted').length,1)
    await pool.request().query("DELETE dbo.opportunity_assessments WHERE company='Isolated SQL Test'")
    const recipientBound=await Promise.all([store.create({...make('bound@example.test'),recipientDailyLimit:1}),store.create({...make('bound@example.test'),recipientDailyLimit:1})])
    assert.equal(recipientBound.filter(x=>x.result==='accepted').length,1)
    assert.equal(recipientBound.filter(x=>x.result==='recipient_limit').length,1)
    const replayKey=key(); const first=await store.create(make('replay@example.test',replayKey)); rows.push(first.row.assessment_id)
    const replay=await store.create(make('replay@example.test',replayKey))
    assert.equal(replay.result,'duplicate'); assert.equal(replay.row.assessment_id,first.row.assessment_id)
    const conflict=await store.create({...make('other@example.test',replayKey),fullName:'Different Details'})
    assert.equal(conflict.result,'duplicate')
    assert.notEqual(conflict.row.full_name,'Different Details','SQL returns the existing row for caller-side conflict detection without altering it')
    await t.test('application lock is used for daily create',async()=>assert.match((await readFile(new URL('../../src/lib/v2/opportunityAssessmentStore.js',import.meta.url),'utf8')),/sp_getapplock/))
    const claimedId=first.row.assessment_id
    const claims=await Promise.all(Array.from({length:8},()=>store.claim(claimedId,'customer')))
    assert.equal(claims.filter(Boolean).length,1)
    await t.test('notification claim is atomic',()=>assert.equal(claims.filter(Boolean).length,1))
    await pool.request().query('UPDATE dbo.opportunity_pdf_generation_slots SET holder_id=NULL,expires_at=NULL')
    const holders=Array.from({length:8},()=>randomUUID())
    const acquired=await Promise.all(holders.map((holder)=>store.acquirePdfGenerationSlot(holder)))
    assert.equal(acquired.filter((slot)=>slot!==null).length,2)
    await t.test('separate SQL connections never acquire more than two global PDF slots',()=>assert.equal(acquired.filter((slot)=>slot!==null).length,2))
    const owners=holders.filter((_,i)=>acquired[i]!==null)
    await store.releasePdfGenerationSlot(owners[0])
    assert.notEqual(await store.acquirePdfGenerationSlot(randomUUID()),null,'released slots are reusable')
    await pool.request().query('UPDATE dbo.opportunity_pdf_generation_slots SET holder_id=NEWID(),expires_at=DATEADD(minute,-1,SYSUTCDATETIME())')
    assert.notEqual(await store.acquirePdfGenerationSlot(randomUUID()),null,'expired leases are recoverable after interruption')
    await t.test('released slots are reusable and interrupted holders expire',async()=>assert.equal(acquired.filter((slot)=>slot!==null).length,2))
    const rollback=pool.request(); await rollback.query("BEGIN TRY BEGIN TRANSACTION; INSERT dbo.opportunity_assessments (assessment_id,idempotency_key,full_name,company,work_email,recipient_hash,country,currency,model_version,pdf_template_version,snapshot_json) VALUES (NEWID(),NEWID(),'x','x','x@example.test',REPLICATE('a',64),'AU','AUD','v','ledgerline-assessment-v1','{}'); THROW 51000,'rollback-test',1; COMMIT; END TRY BEGIN CATCH IF @@TRANCOUNT>0 ROLLBACK; END CATCH;")
    await t.test('transaction rollback leaves no test row',async()=>{const r=await pool.request().query("SELECT COUNT(*) AS n FROM dbo.opportunity_assessments WHERE full_name='x' AND company='x'");assert.equal(r.recordset[0].n,0)})
    await Promise.all(Array.from({length:6},async(_,i)=>{const req=pool.request();await req.input('i',i).query("BEGIN TRY BEGIN TRANSACTION; INSERT dbo.opportunity_assessments (assessment_id,idempotency_key,full_name,company,work_email,recipient_hash,country,currency,model_version,pdf_template_version,snapshot_json) VALUES (NEWID(),NEWID(),'rollback'+CONVERT(varchar(10),@i),'x','x@example.test',REPLICATE('b',64),'AU','AUD','v','ledgerline-assessment-v1','{}'); THROW 51001,'concurrent-rollback',1; COMMIT; END TRY BEGIN CATCH IF @@TRANCOUNT>0 ROLLBACK; END CATCH;") }))
    await t.test('concurrent failing transactions all roll back',async()=>{const r=await pool.request().query("SELECT COUNT(*) AS n FROM dbo.opportunity_assessments WHERE work_email='x@example.test' AND recipient_hash=REPLICATE('b',64)");assert.equal(r.recordset[0].n,0)})
    const recovery = await store.create(make('recovery@example.test'))
    const sent = []
    const queueWorker = makeV2EnquiryNotificationHandler(() => ({ stores: { ledgerline: adapter }, mail: { async sendMail(message) { sent.push(message) } } }), () => ({ LEDGERLINE_CALCULATOR_PROCESSING_ENABLED: 'true' }))
    const recoveryMessage = { type: 'opportunity_assessment', version: 1, assessmentId: recovery.row.assessment_id }
    await queueWorker(recoveryMessage, { log() {}, warn() {}, error() {} })
    const recovered = await store.byId(recovery.row.assessment_id)
    await t.test('actual three-field recovery queue message reaches worker and sends independent HTML to both recipients',()=>{
      assert.deepEqual(Object.keys(recoveryMessage).sort(), ['assessmentId', 'type', 'version'])
      assert.deepEqual(sent.map((item) => item.to), ['recovery@example.test', 'arup@highvolt.tech'])
      assert.ok(sent.every((item) => item.bodyContentType === 'HTML' && item.body.includes('01 | Financial value') && item.body.includes('05 | From opportunity to outcome')))
      assert.equal(recovered.customer_email_status, 'sent')
      assert.equal(recovered.arup_email_status, 'sent')
      assert.ok(recovered.customer_email_submitted_at)
      assert.ok(recovered.arup_email_submitted_at)
      assert.equal(recovered.customer_email_attempts, 1)
      assert.equal(recovered.arup_email_attempts, 1)
    })
  } finally { await pool.request().query("DELETE dbo.opportunity_assessments WHERE company='Isolated SQL Test' OR company='x'").catch(()=>{}); await pool.close(); await admin.request().query(`ALTER DATABASE [${dbName}] SET SINGLE_USER WITH ROLLBACK IMMEDIATE; DROP DATABASE [${dbName}]`).catch(()=>{}); await admin.close() }
})
