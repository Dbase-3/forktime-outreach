// Contacts at scale: filtering, sorting and paging in MongoDB (roadmap target:
// 100k contacts page in under 300 ms). Blanks sort last whichever way, using
// the index for the non-blank part. One contact per number (E.164).

import { Injectable } from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import { allColumns } from "@outreach/core/contacts-table";
import { countryOfZone, toE164 } from "@outreach/core/phone";
import { readTimezone } from "@outreach/core/timezones";
import type { ContactQuery } from "@outreach/core/schemas";
import type { Contact, FieldDef, FieldType } from "@outreach/core/types";
import { Types, type FilterQuery } from "mongoose";
import { ContactChanges } from "../../common/contact-changes";
import { ApiError, conflict, notFound, unprocessable } from "../../common/errors";
import { saveVersioned } from "../../common/versioned";
import { WorkspaceData } from "../../common/workspace-data";
import type { M, Row } from "../../db/models";
import { groupQuery, pathOf } from "./mongo-filter";
import { plainFields, storeFields } from "./typed-fields";

export type ContactOut = Contact & { version: number; lastCallAt: string | null; lastOutcome: string | null; phoneE164: string | null };

export function contactOut(c: Row<"Contact">): ContactOut {
  return {
    id: String(c._id),
    name: c.name,
    phone: c.phone,
    phoneE164: c.phoneE164 ?? null,
    email: c.email ?? undefined,
    timezone: c.timezone ?? null,
    groups: c.groups ?? [],
    fields: plainFields(c.fields as Record<string, unknown>),
    sourceId: c.sourceId ?? undefined,
    createdAt: (c.createdAt ?? new Date()).toISOString(),
    lastCallAt: c.lastCallAt ? c.lastCallAt.toISOString() : null,
    lastOutcome: c.lastOutcome ?? null,
    version: c.version,
  };
}

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** A contact's time zone as typed: blank = none; one that can't be read is refused (never stored as written, never guessed). */
export function zoneOrRefuse(raw: string | null | undefined): string | null {
  if (raw === undefined || raw === null || !raw.trim()) return null;
  const zone = readTimezone(raw);
  if (!zone) throw unprocessable(`"${raw.trim().slice(0, 40)}" isn't a time zone. Use a place like Australia/Sydney, or an offset like GMT+10.`);
  return zone;
}

@Injectable()
export class ContactsService {
  constructor(
    @InjectModel("Contact") private readonly contacts: M<"Contact">,
    private readonly data: WorkspaceData,
    private readonly changes: ContactChanges,
  ) {}

  /** The MongoDB filter for a table query (search, list, rules), for this workspace's live contacts. */
  async filterFor(ws: Types.ObjectId, q: Pick<ContactQuery, "search" | "list" | "filter">, defs?: FieldDef[]): Promise<FilterQuery<Row<"Contact">>> {
    const [fieldDefs, settings] = await Promise.all([defs ?? this.data.defs(ws), this.data.settings(ws)]);
    const types = new Map(allColumns(fieldDefs).map((d) => [d.key, d.type as FieldType]));
    const and: FilterQuery<Row<"Contact">>[] = [{ workspaceId: ws, deletedAt: null }];
    if (q.list) and.push({ groups: q.list });
    const search = q.search.trim();
    if (search) {
      const re = new RegExp(esc(search), "i");
      const digits = search.replace(/\D/g, "");
      and.push({ $or: [{ name: re }, { phone: re }, { email: re }, ...(digits.length >= 3 ? [{ phoneE164: new RegExp(esc(digits)) }] : [])] });
    }
    if (q.filter.rules.length) and.push(groupQuery(q.filter, (k) => types.get(k) ?? "text", { timezone: settings.timezone }) as FilterQuery<Row<"Contact">>);
    return and.length === 1 ? and[0] : { $and: and };
  }

  async query(ws: Types.ObjectId, q: ContactQuery) {
    const filter = await this.filterFor(ws, q);
    const total = await this.contacts.countDocuments(filter);
    const skip = (q.page - 1) * q.pageSize;
    let rows: Row<"Contact">[];
    if (!q.sort) {
      rows = await this.contacts.find(filter).sort({ createdAt: -1, _id: -1 }).skip(skip).limit(q.pageSize).lean();
    } else {
      // Blanks last either way: page through the filled-in ones (index order), then the blanks.
      const path = pathOf(q.sort.key);
      const dir = q.sort.dir === "asc" ? 1 : -1;
      const filled = { $and: [filter, { [path]: { $nin: [null, ""], $exists: true } }] } as FilterQuery<Row<"Contact">>;
      const blank = { $and: [filter, { $or: [{ [path]: { $in: [null, ""] } }, { [path]: { $exists: false } }] }] } as FilterQuery<Row<"Contact">>;
      // Text sorts ignore case (a collation, which can't use the index); numbers, dates and yes/no use the index.
      const sortType = allColumns(await this.data.defs(ws)).find((d) => d.key === q.sort?.key)?.type ?? "text";
      const textual = !["number", "date", "yesno"].includes(sortType) && !["createdAt", "lastCallAt"].includes(path);
      const find = this.contacts.find(filled).sort({ [path]: dir, _id: 1 }).skip(skip).limit(q.pageSize);
      rows = await (textual ? find.collation({ locale: "en", strength: 2, numericOrdering: true }) : find).lean();
      // Only the page where filled-in rows run out needs to know how many there are.
      if (rows.length < q.pageSize) {
        const filledCount = rows.length ? skip + rows.length : await this.contacts.countDocuments(filled);
        const blankSkip = Math.max(0, skip - filledCount);
        rows = rows.concat(await this.contacts.find(blank).sort({ _id: 1 }).skip(blankSkip).limit(q.pageSize - rows.length).lean());
      }
    }
    return { rows: rows.map(contactOut), total, page: q.page, pages: Math.max(1, Math.ceil(total / q.pageSize)) };
  }

  async get(ws: Types.ObjectId, id: Types.ObjectId) {
    const c = await this.contacts.findOne({ _id: id, workspaceId: ws, deletedAt: null }).lean();
    if (!c) throw notFound("That contact");
    return contactOut(c);
  }

  async byIds(ws: Types.ObjectId, ids: string[]) {
    const valid = ids.filter((x) => Types.ObjectId.isValid(x)).map((x) => new Types.ObjectId(x));
    return (await this.contacts.find({ _id: { $in: valid }, workspaceId: ws }).lean()).map(contactOut);
  }

  async create(ws: Types.ObjectId, input: { name: string; phone: string; email?: string; timezone?: string | null; groups: string[]; fields: Record<string, string> }) {
    const [defs, settings] = await Promise.all([this.data.defs(ws), this.data.settings(ws)]);
    const phoneE164 = toE164(input.phone, countryOfZone(settings.timezone));
    if (phoneE164) {
      const existing = await this.contacts.findOne({ workspaceId: ws, phoneE164 }).lean();
      if (existing) throw conflict(`${existing.name || "A contact"} already has that number.`, { contactId: String(existing._id) });
    }
    const doc = await this.contacts.create({ workspaceId: ws, name: input.name, phone: input.phone, phoneE164, email: input.email || undefined, timezone: zoneOrRefuse(input.timezone), groups: input.groups, fields: storeFields(input.fields, defs) });
    await this.changes.record(ws, [{ contactId: doc._id, before: null, after: (doc.fields ?? {}) as Record<string, unknown> }], "edit");
    return contactOut(doc.toObject());
  }

  /**
   * A few people at once onto a list, each answered for: added, already here (put on the list, nothing else about them
   * changed) or left out with why. A field the workspace doesn't have stops all of it: its values would show nowhere.
   */
  async addMany(ws: Types.ObjectId, list: string, people: { name: string; phone: string; email?: string; timezone?: string | null; fields: Record<string, string> }[]) {
    const [defs, settings] = await Promise.all([this.data.defs(ws), this.data.settings(ws)]);
    const unknown = [...new Set(people.flatMap((p) => Object.keys(p.fields)))].filter((k) => !defs.some((d) => d.key === k));
    if (unknown.length) throw unprocessable(`There's no contact field called ${unknown.map((k) => `"${k}"`).join(", ")}, so nobody was added.`);
    const country = countryOfZone(settings.timezone);
    const out = { added: [] as { id: string; name: string; phone: string }[], alreadyHere: [] as { id: string; name: string; phone: string }[], leftOut: [] as { name: string; phone: string; why: string }[] };
    for (const p of people) {
      const phoneE164 = toE164(p.phone, country);
      if (!phoneE164) {
        out.leftOut.push({ name: p.name, phone: p.phone, why: "That isn't a phone number that can be called." });
        continue;
      }
      const here = await this.contacts.findOne({ workspaceId: ws, phoneE164, deletedAt: null }, { name: 1 }).lean();
      if (here) {
        if (list) await this.setList(ws, { _id: here._id }, list, true);
        out.alreadyHere.push({ id: String(here._id), name: here.name, phone: phoneE164 });
        continue;
      }
      try {
        const c = await this.create(ws, { ...p, name: p.name.trim() || phoneE164, groups: list ? [list] : [] });
        out.added.push({ id: c.id, name: c.name, phone: phoneE164 });
      } catch (err) {
        if (!(err instanceof ApiError)) throw err;
        out.leftOut.push({ name: p.name, phone: p.phone, why: err.message });
      }
    }
    return out;
  }

  async save(ws: Types.ObjectId, id: Types.ObjectId, version: number, patch: Partial<{ name: string; phone: string; email: string; timezone: string | null; groups: string[]; fields: Record<string, string> }>) {
    const [defs, settings] = await Promise.all([this.data.defs(ws), this.data.settings(ws)]);
    const set: Record<string, unknown> = {};
    if (patch.name !== undefined) set.name = patch.name;
    if (patch.email !== undefined) set.email = patch.email || undefined;
    if (patch.groups !== undefined) set.groups = patch.groups;
    if (patch.timezone !== undefined) set.timezone = zoneOrRefuse(patch.timezone);
    if (patch.fields !== undefined) set.fields = storeFields(patch.fields, defs);
    if (patch.phone !== undefined) {
      set.phone = patch.phone;
      set.phoneE164 = toE164(patch.phone, countryOfZone(settings.timezone));
    }
    try {
      const before = set.fields ? ((await this.contacts.findOne({ _id: id, workspaceId: ws }, { fields: 1 }).lean())?.fields as Record<string, unknown> | undefined) : undefined;
      const saved = await saveVersioned(this.contacts, { _id: id, workspaceId: ws }, version, { $set: set }, contactOut, "That contact");
      if (set.fields) await this.changes.record(ws, [{ contactId: id, before: before ?? {}, after: set.fields as Record<string, unknown> }], "edit");
      return contactOut(saved);
    } catch (err) {
      if ((err as { code?: number }).code === 11000) throw conflict("Another contact already has that number.");
      throw err;
    }
  }

  /** Soft delete; the number is freed so the person can be added again. */
  async remove(ws: Types.ObjectId, filter: FilterQuery<Row<"Contact">>) {
    const res = await this.contacts.updateMany({ ...filter, workspaceId: ws, deletedAt: null }, { $set: { deletedAt: new Date(), phoneE164: null } });
    return { deleted: res.modifiedCount };
  }

  async setList(ws: Types.ObjectId, filter: FilterQuery<Row<"Contact">>, list: string, add: boolean) {
    const res = await this.contacts.updateMany({ ...filter, workspaceId: ws, deletedAt: null }, add ? { $addToSet: { groups: list } } : { $pull: { groups: list } });
    return { changed: res.modifiedCount };
  }

  async lists(ws: Types.ObjectId): Promise<string[]> {
    return ((await this.contacts.distinct("groups", { workspaceId: ws, deletedAt: null })) as string[]).filter(Boolean).sort();
  }

  /** Every contact matching a filter, a batch at a time (exports, audiences). */
  cursor(filter: FilterQuery<Row<"Contact">>) {
    return this.contacts.find(filter).sort({ _id: 1 }).lean().cursor({ batchSize: 1000 });
  }
}
