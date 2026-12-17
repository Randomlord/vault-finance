-- Finance meetings: transcript and AI notes. Audio is never stored.
-- (0028 is reserved for api_tokens on another branch.)
CREATE TABLE IF NOT EXISTS "meetings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"title" text NOT NULL,
	"status" text DEFAULT 'recording' NOT NULL,
	"transcript" text DEFAULT '' NOT NULL,
	"last_chunk_seq" integer DEFAULT -1 NOT NULL,
	"summary" jsonb,
	"summary_error" text,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ended_at" timestamp with time zone,
	"duration_seconds" integer,
	"created_by" uuid REFERENCES "users"("id") ON DELETE SET NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "meetings_started_at_idx" ON "meetings" ("started_at");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "meeting_action_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"meeting_id" uuid NOT NULL REFERENCES "meetings"("id") ON DELETE CASCADE,
	"position" integer NOT NULL,
	"text" text NOT NULL,
	"owner" text,
	"due" date,
	"done" boolean DEFAULT false NOT NULL,
	"done_at" timestamp with time zone
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "meeting_action_items_meeting_idx" ON "meeting_action_items" ("meeting_id");
