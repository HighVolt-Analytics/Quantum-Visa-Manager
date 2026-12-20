import { createHash } from 'node:crypto'

const emailKey = (email) => createHash('sha256').update(email.trim().toLowerCase()).digest('hex')
const stageLogger = (log) => log ? (stage, durationMs) => log.info('v2_opportunity_assessment_stage', { site: 'ledgerline', stage, durationMs }) : undefined

export class OpportunityAssessmentStore {
  constructor(siteStore, { log } = {}) { this.siteStore = siteStore; this.log = log }
  query(sql, params = {}, stage = 'sql_query') {
    return this.siteStore.query({ transaction: false, statements: [{ sql, params }], stage, onTiming: stageLogger(this.log) })
  }
  async create(input) {
    const result = await this.query(`
      SET NOCOUNT ON;
      SET XACT_ABORT ON;
      DECLARE @today datetime2(0) = CONVERT(date, SYSUTCDATETIME());
      DECLARE @lockResult int;
      DECLARE @resource nvarchar(255) = N'ledgerline-opportunity-global-' + CONVERT(nvarchar(10), CONVERT(date, @today), 23);
      BEGIN TRANSACTION;
      EXEC @lockResult = sys.sp_getapplock @Resource=@resource, @LockMode='Exclusive', @LockOwner='Transaction', @LockTimeout=5000;
      IF @lockResult < 0 BEGIN ROLLBACK; SELECT 'unavailable' AS result; RETURN; END;
      IF EXISTS (SELECT 1 FROM dbo.opportunity_assessments WITH (UPDLOCK, HOLDLOCK) WHERE idempotency_key=@idempotencyKey)
      BEGIN SELECT 'duplicate' AS result, * FROM dbo.opportunity_assessments WHERE idempotency_key=@idempotencyKey; COMMIT; RETURN; END;
      IF (SELECT COUNT_BIG(1) FROM dbo.opportunity_assessments WHERE created_at >= @today) >= @globalDailyLimit
      BEGIN COMMIT; SELECT 'global_limit' AS result; RETURN; END;
      IF (SELECT COUNT_BIG(1) FROM dbo.opportunity_assessments WITH (INDEX(ix_opportunity_assessments_recipient_day)) WHERE recipient_hash=@recipientHash AND created_at >= @today) >= @recipientDailyLimit
      BEGIN COMMIT; SELECT 'recipient_limit' AS result; RETURN; END;
      INSERT dbo.opportunity_assessments (assessment_id,idempotency_key,full_name,company,work_email,recipient_hash,country,currency,model_version,pdf_template_version,snapshot_json)
      OUTPUT 'accepted' AS result, INSERTED.*
      VALUES (@assessmentId,@idempotencyKey,@fullName,@company,@workEmail,@recipientHash,@country,@currency,@modelVersion,@pdfTemplateVersion,@snapshotJson);
      COMMIT;`, {
      assessmentId: input.assessmentId, idempotencyKey: input.idempotencyKey,
      globalDailyLimit: input.globalDailyLimit || 20, recipientDailyLimit: input.recipientDailyLimit || 3,
      fullName: input.fullName, company: input.company, workEmail: input.workEmail,
      recipientHash: emailKey(input.workEmail), country: input.snapshot.inputs.country,
      currency: input.snapshot.inputs.currency, modelVersion: input.snapshot.modelVersion,
      pdfTemplateVersion: input.snapshot.reportTemplateVersion || 'ledgerline-assessment-v1',
      snapshotJson: JSON.stringify(input.snapshot),
    }, 'sql_assessment_atomic_create')
    const row = result.rows?.[0]
    if (!row) throw new Error('assessment_create_unconfirmed')
    return { result: row.result, row }
  }
  async byId(id) {
    const result = await this.query('SELECT TOP (1) * FROM dbo.opportunity_assessments WHERE assessment_id=@id', { id }, 'sql_assessment_lookup')
    return result.rows?.[0] || null
  }
  async acquirePdfGenerationSlot(holderId) {
    const r = await this.query(`UPDATE TOP (1) dbo.opportunity_pdf_generation_slots WITH (UPDLOCK,READPAST,ROWLOCK)
      SET holder_id=@holder, expires_at=DATEADD(minute,2,SYSUTCDATETIME()) OUTPUT INSERTED.slot_id
      WHERE holder_id IS NULL OR expires_at<SYSUTCDATETIME()`, { holder: holderId }, 'sql_assessment_pdf_slot_acquire')
    return r.rows?.[0]?.slot_id ?? null
  }
  async releasePdfGenerationSlot(holderId) {
    return this.query(`UPDATE dbo.opportunity_pdf_generation_slots SET holder_id=NULL,expires_at=NULL WHERE holder_id=@holder`, { holder: holderId }, 'sql_assessment_pdf_slot_release')
  }
  async claim(id, recipient) {
    const prefix = recipient === 'customer' ? 'customer' : 'arup'
    const status = `${prefix}_email_status`
    const attempts = `${prefix}_email_attempts`
    const retryable = `${prefix}_email_retryable`
    const updated = `${prefix}_email_updated_at`
    const attempted = `${prefix}_email_last_attempt_at`
    // Identifier fragments above are a closed internal enum, never client input.
    const result = await this.query(`UPDATE dbo.opportunity_assessments SET ${status}='sending',${attempted}=SYSUTCDATETIME(),${attempts}=${attempts}+1,${retryable}=0,${updated}=SYSUTCDATETIME(),updated_at=SYSUTCDATETIME() OUTPUT INSERTED.* WHERE assessment_id=@id AND ${attempts}<3 AND (${status}='pending' OR (${status}='failed' AND ${retryable}=1 AND ${updated}<DATEADD(second,-CASE WHEN ${attempts}=1 THEN 60 WHEN ${attempts}=2 THEN 120 ELSE 240 END,SYSUTCDATETIME())))`, { id }, 'sql_assessment_notification_claim')
    return result.rows?.[0] || null
  }
  async setOutcome(id, recipient, status, retryable = false) {
    const prefix = recipient === 'customer' ? 'customer' : 'arup'
    return this.query(`UPDATE dbo.opportunity_assessments SET ${prefix}_email_status=@status,${prefix}_email_retryable=@retryable,${prefix}_email_submitted_at=CASE WHEN @status='sent' THEN SYSUTCDATETIME() ELSE ${prefix}_email_submitted_at END,${prefix}_email_updated_at=SYSUTCDATETIME(),updated_at=SYSUTCDATETIME() WHERE assessment_id=@id`, { id, status, retryable }, 'sql_assessment_notification_status')
  }
  async staleSendingUnknown() {
    return this.query(`UPDATE dbo.opportunity_assessments SET customer_email_status=CASE WHEN customer_email_status='sending' AND customer_email_updated_at<DATEADD(minute,-5,SYSUTCDATETIME()) THEN 'unknown' ELSE customer_email_status END,customer_email_retryable=CASE WHEN customer_email_status='sending' AND customer_email_updated_at<DATEADD(minute,-5,SYSUTCDATETIME()) THEN 0 ELSE customer_email_retryable END,arup_email_status=CASE WHEN arup_email_status='sending' AND arup_email_updated_at<DATEADD(minute,-5,SYSUTCDATETIME()) THEN 'unknown' ELSE arup_email_status END,arup_email_retryable=CASE WHEN arup_email_status='sending' AND arup_email_updated_at<DATEADD(minute,-5,SYSUTCDATETIME()) THEN 0 ELSE arup_email_retryable END,updated_at=SYSUTCDATETIME() WHERE (customer_email_status='sending' AND customer_email_updated_at<DATEADD(minute,-5,SYSUTCDATETIME())) OR (arup_email_status='sending' AND arup_email_updated_at<DATEADD(minute,-5,SYSUTCDATETIME()))`, {}, 'sql_assessment_recovery_stale')
  }
  async pending(limit = 10) {
    const result = await this.query(`SELECT TOP (@limit) assessment_id FROM dbo.opportunity_assessments WHERE customer_email_status='pending' OR arup_email_status='pending' OR (customer_email_status='failed' AND customer_email_retryable=1 AND customer_email_attempts<3 AND customer_email_updated_at<DATEADD(second,-CASE WHEN customer_email_attempts=1 THEN 60 WHEN customer_email_attempts=2 THEN 120 ELSE 240 END,SYSUTCDATETIME())) OR (arup_email_status='failed' AND arup_email_retryable=1 AND arup_email_attempts<3 AND arup_email_updated_at<DATEADD(second,-CASE WHEN arup_email_attempts=1 THEN 60 WHEN arup_email_attempts=2 THEN 120 ELSE 240 END,SYSUTCDATETIME())) ORDER BY created_at`, { limit }, 'sql_assessment_recovery_backlog')
    return result.rows || []
  }
  async list({ status = '', from = '', to = '', search = '', offset = 0, limit = 20 }) {
    const where = `(@status='' OR enquiry_status=@status) AND (@from='' OR created_at>=@from) AND (@to='' OR created_at<DATEADD(day,1,@to)) AND (@search='' OR full_name LIKE @like OR company LIKE @like OR work_email LIKE @like)`
    const params = { status, from, to, search, like: `%${search}%`, offset, limit }
    const [page, counts] = await Promise.all([
      this.query(`SELECT assessment_id,full_name,company,work_email,country,currency,model_version,pdf_template_version,enquiry_status,customer_email_status,customer_email_attempts,customer_email_last_attempt_at,customer_email_submitted_at,arup_email_status,arup_email_attempts,arup_email_last_attempt_at,arup_email_submitted_at,created_at,updated_at,JSON_VALUE(snapshot_json,'$.inputs.invoices') AS monthly_invoices,JSON_VALUE(snapshot_json,'$.inputs.minutes') AS minutes_per_invoice,JSON_VALUE(snapshot_json,'$.inputs.cost') AS employee_cost,JSON_VALUE(snapshot_json,'$.inputs.reduction') AS reduction_percent,JSON_VALUE(snapshot_json,'$.inputs.delay') AS delay_months,JSON_VALUE(snapshot_json,'$.metrics.annual.net') AS annual_opportunity,JSON_VALUE(snapshot_json,'$.metrics.net') AS monthly_opportunity,JSON_VALUE(snapshot_json,'$.metrics.roi') AS potential_roi,JSON_VALUE(snapshot_json,'$.metrics.annual.hours') AS hours_returned FROM dbo.opportunity_assessments WHERE ${where} ORDER BY created_at DESC OFFSET @offset ROWS FETCH NEXT @limit ROWS ONLY`, params, 'sql_assessment_portal_list'),
      this.query(`SELECT COUNT_BIG(1) AS total,SUM(CASE WHEN enquiry_status='new' THEN 1 ELSE 0 END) AS newCount,SUM(CASE WHEN enquiry_status='contacted' THEN 1 ELSE 0 END) AS contactedCount,SUM(CASE WHEN enquiry_status='closed' THEN 1 ELSE 0 END) AS closedCount,SUM(CASE WHEN customer_email_status IN ('failed','unknown') OR arup_email_status IN ('failed','unknown') THEN 1 ELSE 0 END) AS notificationIssues FROM dbo.opportunity_assessments WHERE ${where}`, params, 'sql_assessment_portal_summary'),
    ])
    return { rows: page.rows || [], summary: counts.rows?.[0] || {} }
  }
  async setStatus(id, status) {
    return this.query(`UPDATE dbo.opportunity_assessments SET enquiry_status=@status,updated_at=SYSUTCDATETIME() OUTPUT INSERTED.assessment_id,INSERTED.enquiry_status WHERE assessment_id=@id`, { id, status }, 'sql_assessment_portal_status')
  }
}
