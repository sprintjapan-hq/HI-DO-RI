ALTER TABLE "polls" ADD COLUMN "passcode_hash" text;--> statement-breakpoint
ALTER TABLE "polls" ADD COLUMN "passcode_version" integer DEFAULT 0 NOT NULL;
