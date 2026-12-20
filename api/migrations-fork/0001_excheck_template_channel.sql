CREATE TABLE IF NOT EXISTS "excheck_template_channel" (
	"uid" text PRIMARY KEY NOT NULL,
	"created" timestamp with time zone DEFAULT Now() NOT NULL,
	"username" text NOT NULL,
	"channels" jsonb DEFAULT '[]'::jsonb NOT NULL
);
