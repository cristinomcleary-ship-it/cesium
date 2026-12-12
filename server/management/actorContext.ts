import type { IncomingMessage } from "node:http";
import { readFile } from "node:fs/promises";
import type { LibraryRecord } from "../../src/projectLibrary.ts";
import type { Actor } from "./domain.ts";
// Share only the decoded index for this exact file request. Authorization,
// tombstones and filesystem bounds are deliberately not cached.
const libraryReads = new WeakMap<IncomingMessage, { path: string; result: Promise<LibraryRecord> }>();
export function readLibraryMetadata(req: IncomingMessage, path: string): Promise<LibraryRecord> {
 const saved = libraryReads.get(req);
 if (saved?.path === path) return saved.result;
 const result = readFile(path, "utf8").then(data => JSON.parse(data) as LibraryRecord);
 libraryReads.set(req, { path, result });
 return result;
}
/** A server-only side channel. No header or payload field can supply this identity. */
const trustedActors = new WeakMap<IncomingMessage, Actor>();
const actorChecks = new WeakMap<IncomingMessage, () => Actor>();
export function setManagementActor(req: IncomingMessage, actor: Actor, revalidate?: () => Actor): void {
 trustedActors.set(req, actor);
 if (revalidate) actorChecks.set(req, revalidate); else actorChecks.delete(req);
}
export function managementActor(req: IncomingMessage): Actor | undefined { return trustedActors.get(req); }
/** A server-owned authentication callback; request headers can never provide it. */
export function revalidateManagementActor(req: IncomingMessage): Actor | undefined {
 const check = actorChecks.get(req); if (!check) return undefined;
 const actor = check(); trustedActors.set(req, actor); return actor;
}

/** Classify saved library records without accepting a client-supplied role or permission. */
export function managementResourceReadable(actor: Actor | undefined, kind: string): boolean {
 if (!actor) return true; // Standalone legacy host; managed host always attaches an authenticated actor first.
 if (actor.taskIds) return false;
 const permission = ["3D Tiles","Model","Imagery"].includes(kind) ? "models" : kind === "Drone Video" ? "media" : ["CAD","GIS"].includes(kind) ? "files" : undefined;
 return permission ? actor.permissions.includes(permission) : ["models","files","media"].every(p=>actor.permissions.includes(p as "models"|"files"|"media"));
}
