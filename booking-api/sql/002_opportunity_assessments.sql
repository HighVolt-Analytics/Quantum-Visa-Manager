/* Additive migration for versioned Ledgerline Opportunity Calculator assessments.
   Run only after explicit production approval. Uses existing Ledgerline database. */
IF OBJECT_ID(N'dbo.opportunity_assessments', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.opportunity_assessments (
    assessment_id uniqueidentifier NOT NULL CONSTRAINT pk_opportunity_assessments PRIMARY KEY,
    idempotency_key uniqueidentifier NOT NULL,
    full_name nvarchar(160) NOT NULL,
    company nvarchar(180) NOT NULL,
    work_email nvarchar(254) NOT NULL,
    recipient_hash char(64) NOT NULL,
    country char(2) NOT NULL,
    currency char(3) NOT NULL,
    model_version varchar(40) NOT NULL,
    pdf_template_version varchar(40) NOT NULL CONSTRAINT df_opportunity_assessment_pdf_template DEFAULT 'ledgerline-assessment-v1',
    snapshot_json nvarchar(max) NOT NULL,
    enquiry_status varchar(20) NOT NULL CONSTRAINT df_opportunity_assessment_status DEFAULT 'new',
    customer_email_status varchar(20) NOT NULL CONSTRAINT df_opportunity_assessment_customer_status DEFAULT 'pending',
    customer_email_attempts tinyint NOT NULL CONSTRAINT df_opportunity_assessment_customer_attempts DEFAULT 0,
    customer_email_retryable bit NOT NULL CONSTRAINT df_opportunity_assessment_customer_retryable DEFAULT 0,
    customer_email_updated_at datetime2(0) NOT NULL CONSTRAINT df_opportunity_assessment_customer_updated DEFAULT SYSUTCDATETIME(),
    customer_email_last_attempt_at datetime2(0) NULL,
    customer_email_submitted_at datetime2(0) NULL,
    arup_email_status varchar(20) NOT NULL CONSTRAINT df_opportunity_assessment_arup_status DEFAULT 'pending',
    arup_email_attempts tinyint NOT NULL CONSTRAINT df_opportunity_assessment_arup_attempts DEFAULT 0,
    arup_email_retryable bit NOT NULL CONSTRAINT df_opportunity_assessment_arup_retryable DEFAULT 0,
    arup_email_updated_at datetime2(0) NOT NULL CONSTRAINT df_opportunity_assessment_arup_updated DEFAULT SYSUTCDATETIME(),
    arup_email_last_attempt_at datetime2(0) NULL,
    arup_email_submitted_at datetime2(0) NULL,
    created_at datetime2(0) NOT NULL CONSTRAINT df_opportunity_assessment_created DEFAULT SYSUTCDATETIME(),
    updated_at datetime2(0) NOT NULL CONSTRAINT df_opportunity_assessment_updated DEFAULT SYSUTCDATETIME(),
    CONSTRAINT uq_opportunity_assessment_idempotency UNIQUE (idempotency_key),
    CONSTRAINT ck_opportunity_assessment_customer_attempts CHECK (customer_email_attempts <= 3),
    CONSTRAINT ck_opportunity_assessment_arup_attempts CHECK (arup_email_attempts <= 3),
    CONSTRAINT ck_opportunity_assessment_enquiry_status CHECK (enquiry_status IN ('new','contacted','closed')),
    CONSTRAINT ck_opportunity_assessment_customer_status CHECK (customer_email_status IN ('pending','sending','sent','failed','unknown')),
    CONSTRAINT ck_opportunity_assessment_arup_status CHECK (arup_email_status IN ('pending','sending','sent','failed','unknown'))
  );
  CREATE INDEX ix_opportunity_assessments_created ON dbo.opportunity_assessments(created_at DESC) INCLUDE (full_name, company, work_email, country, currency, enquiry_status, customer_email_status, arup_email_status);
  CREATE INDEX ix_opportunity_assessments_recipient_day ON dbo.opportunity_assessments(recipient_hash, created_at);
  CREATE INDEX ix_opportunity_assessments_recovery ON dbo.opportunity_assessments(customer_email_status, arup_email_status, created_at) INCLUDE (assessment_id, customer_email_attempts, arup_email_attempts);
END;

IF COL_LENGTH(N'dbo.opportunity_assessments', N'pdf_template_version') IS NULL
  ALTER TABLE dbo.opportunity_assessments ADD pdf_template_version varchar(40) NOT NULL CONSTRAINT df_opportunity_assessment_pdf_template DEFAULT 'ledgerline-assessment-v1' WITH VALUES;
IF COL_LENGTH(N'dbo.opportunity_assessments', N'customer_email_last_attempt_at') IS NULL ALTER TABLE dbo.opportunity_assessments ADD customer_email_last_attempt_at datetime2(0) NULL;
IF COL_LENGTH(N'dbo.opportunity_assessments', N'customer_email_submitted_at') IS NULL ALTER TABLE dbo.opportunity_assessments ADD customer_email_submitted_at datetime2(0) NULL;
IF COL_LENGTH(N'dbo.opportunity_assessments', N'arup_email_last_attempt_at') IS NULL ALTER TABLE dbo.opportunity_assessments ADD arup_email_last_attempt_at datetime2(0) NULL;
IF COL_LENGTH(N'dbo.opportunity_assessments', N'arup_email_submitted_at') IS NULL ALTER TABLE dbo.opportunity_assessments ADD arup_email_submitted_at datetime2(0) NULL;

IF OBJECT_ID(N'dbo.opportunity_pdf_generation_slots', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.opportunity_pdf_generation_slots (
    slot_id tinyint NOT NULL CONSTRAINT pk_opportunity_pdf_generation_slots PRIMARY KEY,
    holder_id uniqueidentifier NULL,
    expires_at datetime2(0) NULL
  );
END;
IF NOT EXISTS (SELECT 1 FROM dbo.opportunity_pdf_generation_slots WHERE slot_id=1) INSERT dbo.opportunity_pdf_generation_slots(slot_id) VALUES(1);
IF NOT EXISTS (SELECT 1 FROM dbo.opportunity_pdf_generation_slots WHERE slot_id=2) INSERT dbo.opportunity_pdf_generation_slots(slot_id) VALUES(2);
GO
