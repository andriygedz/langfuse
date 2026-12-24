ALTER TABLE "prompts" ADD COLUMN IF NOT EXISTS "template_format" TEXT NOT NULL DEFAULT 'langfuse';
