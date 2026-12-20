/** Parameterized access to the pre-existing Ledgerline.dbo.enquiries table. No DDL. */
export class EnquiriesStore {
  constructor(siteStore, { log } = {}) { this.siteStore = siteStore; this.log = log }
  query(sql, params = {}, stage = 'sql_query') {
    const onTiming = this.log
      ? (name, durationMs) => this.log.info('v2_enquiry_stage', { site: 'ledgerline', stage: name, durationMs })
      : undefined
    return this.siteStore.query({ transaction: false, statements: [{ sql, params }], stage, onTiming })
  }
  async byKey(key) {
    const result = await this.query('SELECT TOP (1) * FROM dbo.enquiries WHERE idempotency_key = @key', { key }, 'sql_idempotency_lookup')
    return result.rows?.[0] || null
  }
  async byId(id) {
    const result = await this.query('SELECT TOP (1) * FROM dbo.enquiries WHERE enquiry_id = @id', { id }, 'sql_enquiry_lookup')
    return result.rows?.[0] || null
  }
  async insert(row) {
    return this.query(`INSERT INTO dbo.enquiries
      (site, source, full_name, work_email, company, phone_number, assigned_to, enquiry_status, email_status, email_attempts, idempotency_key)
      OUTPUT INSERTED.*
      VALUES (@site, @source, @fullName, @workEmail, @company, @phoneNumber, @assignedTo, 'new', 'pending', 0, @idempotencyKey)`, row, 'sql_enquiry_insert')
  }
  async list({ status = '', from = '', to = '', search = '', offset = 0, limit = 50 }) {
    const where = ['site = @site']
    const params = { site: 'ledgerline', status, from, to, search: `%${search}%`, offset, limit }
    if (status) where.push('enquiry_status = @status')
    if (from) where.push('created_at >= @from')
    if (to) where.push('created_at < DATEADD(day, 1, @to)')
    if (search) where.push('(full_name LIKE @search OR work_email LIKE @search OR company LIKE @search OR phone_number LIKE @search)')
    const clause = where.join(' AND ')
    const result = await this.query(`SELECT * FROM dbo.enquiries WHERE ${clause} ORDER BY created_at DESC OFFSET @offset ROWS FETCH NEXT @limit ROWS ONLY`, params)
    const counts = await this.query(`SELECT (SELECT COUNT(*) FROM dbo.enquiries WHERE ${clause}) total,
      SUM(CASE WHEN enquiry_status = 'new' THEN 1 ELSE 0 END) newCount,
      SUM(CASE WHEN enquiry_status = 'contacted' THEN 1 ELSE 0 END) contactedCount,
      SUM(CASE WHEN enquiry_status = 'closed' THEN 1 ELSE 0 END) closedCount,
      SUM(CASE WHEN email_status IN ('failed','unknown') THEN 1 ELSE 0 END) notificationIssues
      FROM dbo.enquiries WHERE site = @site`, params)
    return { rows: result.rows || [], summary: counts.rows?.[0] || {} }
  }
  async setStatus(id, status) {
    return this.query(`UPDATE dbo.enquiries SET enquiry_status = @status, updated_at = SYSUTCDATETIME()
      OUTPUT INSERTED.* WHERE enquiry_id = @id AND site = 'ledgerline'`, { id, status })
  }
  async claimEmail(id) {
    return this.query(`UPDATE dbo.enquiries SET email_status = 'sending', email_attempts = email_attempts + 1, updated_at = SYSUTCDATETIME()
      OUTPUT INSERTED.* WHERE enquiry_id = @id AND site = 'ledgerline' AND email_attempts < 3
      AND (email_status = 'pending' OR (email_status = 'failed' AND updated_at < DATEADD(second, -60, SYSUTCDATETIME())))`, { id }, 'sql_notification_claim')
  }
  async setEmail(id, status) {
    return this.query(`UPDATE dbo.enquiries SET email_status = @status,
      email_sent_at = CASE WHEN @status = 'sent' THEN SYSUTCDATETIME() ELSE email_sent_at END,
      updated_at = SYSUTCDATETIME() WHERE enquiry_id = @id AND site = 'ledgerline'`, { id, status }, 'sql_notification_status')
  }
  async markStaleSendingUnknown() {
    return this.query(`UPDATE dbo.enquiries SET email_status = 'unknown', updated_at = SYSUTCDATETIME()
      WHERE site = 'ledgerline' AND email_status = 'sending' AND updated_at < DATEADD(minute, -5, SYSUTCDATETIME())`, {}, 'sql_notification_recovery')
  }
  async pendingNotifications(limit = 20) {
    const result = await this.query(`SELECT TOP (@limit) enquiry_id, email_status FROM dbo.enquiries
      WHERE site = 'ledgerline' AND email_attempts < 3
      AND (email_status = 'pending' OR (email_status = 'failed' AND updated_at < DATEADD(second, -60, SYSUTCDATETIME())))
      ORDER BY created_at ASC`, { limit }, 'sql_notification_backlog')
    return result.rows || []
  }
  async recoverableNotifications(limit = 20) {
    const result = await this.query(`
      UPDATE dbo.enquiries SET email_status='unknown',updated_at=SYSUTCDATETIME()
        WHERE site='ledgerline' AND email_status='sending' AND updated_at<DATEADD(minute,-5,SYSUTCDATETIME());
      UPDATE dbo.opportunity_assessments SET
        customer_email_status=CASE WHEN customer_email_status='sending' AND customer_email_updated_at<DATEADD(minute,-5,SYSUTCDATETIME()) THEN 'unknown' ELSE customer_email_status END,
        customer_email_retryable=CASE WHEN customer_email_status='sending' AND customer_email_updated_at<DATEADD(minute,-5,SYSUTCDATETIME()) THEN 0 ELSE customer_email_retryable END,
        arup_email_status=CASE WHEN arup_email_status='sending' AND arup_email_updated_at<DATEADD(minute,-5,SYSUTCDATETIME()) THEN 'unknown' ELSE arup_email_status END,
        arup_email_retryable=CASE WHEN arup_email_status='sending' AND arup_email_updated_at<DATEADD(minute,-5,SYSUTCDATETIME()) THEN 0 ELSE arup_email_retryable END,
        updated_at=SYSUTCDATETIME()
        WHERE (customer_email_status='sending' AND customer_email_updated_at<DATEADD(minute,-5,SYSUTCDATETIME())) OR (arup_email_status='sending' AND arup_email_updated_at<DATEADD(minute,-5,SYSUTCDATETIME()));
      SELECT TOP (@limit) notification_type,notification_id FROM (
        SELECT 'enquiry' AS notification_type,enquiry_id AS notification_id,created_at FROM dbo.enquiries
          WHERE site='ledgerline' AND email_attempts<3 AND (email_status='pending' OR (email_status='failed' AND updated_at<DATEADD(second,-60,SYSUTCDATETIME())))
        UNION ALL
        SELECT 'opportunity_assessment',assessment_id,created_at FROM dbo.opportunity_assessments
          WHERE customer_email_status='pending' OR arup_email_status='pending'
            OR (customer_email_status='failed' AND customer_email_retryable=1 AND customer_email_attempts<3 AND customer_email_updated_at<DATEADD(second,-CASE WHEN customer_email_attempts=1 THEN 60 WHEN customer_email_attempts=2 THEN 120 ELSE 240 END,SYSUTCDATETIME()))
            OR (arup_email_status='failed' AND arup_email_retryable=1 AND arup_email_attempts<3 AND arup_email_updated_at<DATEADD(second,-CASE WHEN arup_email_attempts=1 THEN 60 WHEN arup_email_attempts=2 THEN 120 ELSE 240 END,SYSUTCDATETIME()))
      ) pending ORDER BY created_at ASC`, { limit }, 'sql_notification_recovery_scan')
    return result.rows || []
  }
}
