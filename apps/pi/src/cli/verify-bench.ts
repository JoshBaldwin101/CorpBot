import { openDatabase } from "../db/connection.js";
import { snapshotTables } from "../db/digest.js";

const path = process.argv[2];
if (!path) throw new Error("Usage: db:verify-bench <database-copy>");
const sqlite = openDatabase(path);
const started = process.hrtime.bigint();
const first = snapshotTables(sqlite);
const second = snapshotTables(sqlite);
const elapsedMs = Number(process.hrtime.bigint() - started) / 1_000_000;
let bytes = 0;
for (const snap of first.values()) bytes += snap.digest.length;
console.log(JSON.stringify({ elapsedMs: Math.round(elapsedMs), tables: first.size, matched: [...first.keys()].every((name) => first.get(name)?.digest === second.get(name)?.digest), digestChars: bytes, heapUsed: process.memoryUsage().heapUsed }));
sqlite.close();
