import {
  integer,
  pgTable,
  serial,
  text,
  timestamp,
} from "drizzle-orm/pg-core";
import { customType } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";
import { pollsTable } from "./polls";

const bytea = customType<{ data: Buffer; notNull: false; default: false }>({
  dataType() {
    return "bytea";
  },
});

export const pollBannersTable = pgTable("poll_banners", {
  id: serial("id").primaryKey(),
  pollId: integer("poll_id")
    .notNull()
    .unique()
    .references(() => pollsTable.id, { onDelete: "cascade" }),
  data: bytea("data").notNull(),
  contentType: text("content_type").notNull(),
  byteSize: integer("byte_size").notNull(),
  width: integer("width").notNull(),
  height: integer("height").notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
});

export const insertPollBannerSchema = createInsertSchema(pollBannersTable).omit({
  id: true,
  updatedAt: true,
});

export type InsertPollBanner = z.infer<typeof insertPollBannerSchema>;
export type PollBanner = typeof pollBannersTable.$inferSelect;
