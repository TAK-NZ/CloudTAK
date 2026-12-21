CREATE TABLE IF NOT EXISTS "basemap_offline" (
	"basemap" integer PRIMARY KEY NOT NULL,
	"updated" timestamp with time zone DEFAULT Now() NOT NULL,
	"enabled" boolean DEFAULT false NOT NULL,
	"packs" jsonb DEFAULT '[]'::jsonb NOT NULL
);
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "basemap_offline" ADD CONSTRAINT "basemap_offline_basemap_basemaps_id_fk" FOREIGN KEY ("basemap") REFERENCES "public"."basemaps"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
