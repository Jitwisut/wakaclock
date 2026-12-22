import { afterEach, describe, expect, it, vi } from "vitest";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { HeartbeatBufferManager } from "../src/buffer";
import { Logger } from "../src/logging";
import type { WakaclockConfigSnapshot } from "../src/types";
const directories: string[]=[];
const faults=vi.hoisted(()=>({write:false}));
vi.mock("node:fs",async importOriginal=>{
  const actual=await importOriginal<typeof import("node:fs")>();
  return {...actual,writeFileSync:(...args:Parameters<typeof actual.writeFileSync>)=>{
    if(faults.write)throw Object.assign(new Error("fixture disk full"),{code:"ENOSPC"});
    return actual.writeFileSync(...args);
  }};
});
const config=():WakaclockConfigSnapshot=>({cliPath:"",flushIntervalMs:30000,heartbeatRateLimitMs:120000,sameFileHeartbeatMs:120000,idleMs:900000,statusBarEnabled:true,debugLogging:false,trackDebugSessions:true,trackBuildTasks:true,trackClipboardActions:true});
afterEach(async()=>{faults.write=false;await Promise.all(directories.splice(0).map(dir=>fs.rm(dir,{recursive:true,force:true})));});
describe("editor durable recovery",()=>{
  it("never adopts or sends a damaged checkpoint before explicit Apply",async()=>{
    const directory=await fs.mkdtemp(path.join(os.tmpdir(),"editor-explicit-repair-"));directories.push(directory);
    const failed=vi.fn().mockRejectedValue(new Error("offline"));
    const first=new HeartbeatBufferManager(config,{sendHeartbeat:vi.fn(),acceptJournalBatch:failed},new Logger(()=>false));first.enableJournal(directory,"scope");
    await first.recordExternalFileChange("/historical/file.ts",{event_id:"original",change_kind:"modify",lines_added:1},10000);first.closeJournal();
    const folders=await fs.readdir(directory); const source=path.join(directory,folders[0],"metadata.jsonl");
    await fs.appendFile(source,'{"torn":'); const original=await fs.readFile(source);
    const accept=vi.fn(); const recovered=new HeartbeatBufferManager(config,{sendHeartbeat:vi.fn(),acceptJournalBatch:accept},new Logger(()=>false));recovered.enableJournal(directory,"scope");
    await recovered.flushAllBuffers("shutdown",900000);
    expect(accept).not.toHaveBeenCalled(); expect(recovered.getJournalHealth()?.errorCode).toBe("journal_corrupt_recovery_source");
    expect(await fs.readFile(source)).toEqual(original); recovered.closeJournal();
  });
  it("does not report a redrive success if its journal checkpoint fails, and replays the retained ID after restart",async()=>{
    const directory=await fs.mkdtemp(path.join(os.tmpdir(),"editor-redrive-disk-"));directories.push(directory);
    const accept=vi.fn().mockImplementation(async(_scope,payloads)=>payloads.map((payload:any)=>({heartbeat_id:payload.heartbeat_id,status:"permanent_rejection",error_code:"invalid_metadata"})));
    const cli={sendHeartbeat:vi.fn(),acceptJournalBatch:accept};
    const first=new HeartbeatBufferManager(config,cli,new Logger(()=>false));first.enableJournal(directory,"scope");
    await first.recordExternalFileChange("/historical/file.ts",{event_id:"original",change_kind:"modify",lines_added:1},10000);
    const original=structuredClone(accept.mock.calls[0][1]);
    accept.mockImplementationOnce(async()=>{faults.write=true;return [{heartbeat_id:"original",status:"accepted"}];});
    await expect(first.retryRejectedJournalItem("original")).rejects.toThrow("journal_write_failure");
    expect(first.getJournalHealth()?.status).toBe("corrupt");expect(first.getJournalHealth()?.pending).toBe(1);
    faults.write=false;first.closeJournal();
    const recovered=new HeartbeatBufferManager(config,cli,new Logger(()=>false));recovered.enableJournal(directory,"scope");
    expect(recovered.getJournalHealth()?.deadLetter).toBe(1);
    accept.mockResolvedValueOnce([{heartbeat_id:"original",status:"duplicate"}]);
    expect(await recovered.retryRejectedJournalItem("original")).toBe(true);expect(accept.mock.calls[2][1]).toEqual(original);recovered.closeJournal();
  });
  it("redrives a quarantined record with its original payload and duplicate durable ACK",async()=>{
    const directory=await fs.mkdtemp(path.join(os.tmpdir(),"editor-redrive-"));directories.push(directory);
    const accept=vi.fn().mockImplementation(async(_scope,payloads)=>payloads.map((payload:any)=>({heartbeat_id:payload.heartbeat_id,status:"permanent_rejection",error_code:"invalid_metadata"})));
    const cli={sendHeartbeat:vi.fn(),acceptJournalBatch:accept};
    const first=new HeartbeatBufferManager(config,cli,new Logger(()=>false));first.enableJournal(directory,"scope");
    await first.recordExternalFileChange("/historical/file.ts",{event_id:"retained-original",change_kind:"modify",lines_added:2},10000);
    const original=structuredClone(accept.mock.calls[0][1]);first.closeJournal();
    const recovered=new HeartbeatBufferManager(config,cli,new Logger(()=>false));recovered.enableJournal(directory,"scope");
    expect(recovered.rejectedJournalItems()).toEqual([{id:"retained-original",errorCode:"invalid_metadata",time:10}]);
    accept.mockRejectedValueOnce(new Error("response lost"));
    await expect(recovered.retryRejectedJournalItem("retained-original")).rejects.toThrow("response lost");
    expect(recovered.getJournalHealth()?.deadLetter).toBe(1);
    accept.mockResolvedValueOnce([{heartbeat_id:"retained-original",status:"duplicate"}]);
    expect(await recovered.retryRejectedJournalItem("retained-original")).toBe(true);
    expect(accept.mock.calls[1][1]).toEqual(original);expect(accept.mock.calls[2][1]).toEqual(original);
    expect(recovered.getJournalHealth()?.pending).toBe(0);expect(recovered.getJournalHealth()?.deadLetter).toBe(0);recovered.closeJournal();
    const restart=new HeartbeatBufferManager(config,cli,new Logger(()=>false));restart.enableJournal(directory,"scope");
    expect(restart.rejectedJournalItems()).toEqual([]);expect(cli.sendHeartbeat).not.toHaveBeenCalled();restart.closeJournal();
  });
  it("returns a transient redrive rejection to retained pending delivery without changing its event",async()=>{
    const directory=await fs.mkdtemp(path.join(os.tmpdir(),"editor-redrive-retry-"));directories.push(directory);
    const accept=vi.fn().mockImplementation(async(_scope,payloads)=>payloads.map((payload:any)=>({heartbeat_id:payload.heartbeat_id,status:"permanent_rejection",error_code:"invalid_metadata"})));
    const manager=new HeartbeatBufferManager(config,{sendHeartbeat:vi.fn(),acceptJournalBatch:accept},new Logger(()=>false));manager.enableJournal(directory,"scope");
    await manager.recordExternalFileChange("/historical/file.ts",{event_id:"original",change_kind:"modify",lines_added:1},10000);
    const original=structuredClone(accept.mock.calls[0][1]);
    accept.mockResolvedValueOnce([{heartbeat_id:"original",status:"recoverable_rejection",error_code:"queue_write_failed"}]);
    expect(await manager.retryRejectedJournalItem("original")).toBe(false);
    expect(manager.getJournalHealth()?.deadLetter).toBe(0);expect(manager.getJournalHealth()?.pending).toBe(1);manager.closeJournal();
    const recovered=new HeartbeatBufferManager(config,{sendHeartbeat:vi.fn(),acceptJournalBatch:accept},new Logger(()=>false));recovered.enableJournal(directory,"scope");
    accept.mockResolvedValueOnce([{heartbeat_id:"original",status:"accepted"}]);await recovered.flushAllBuffers("shutdown",900000);
    expect(accept.mock.calls[2][1]).toEqual(original);expect(recovered.getJournalHealth()?.pending).toBe(0);recovered.closeJournal();
  });
  it("retains a rejected original while accepting a good sibling and preserves the dead letter after restart",async()=>{
    const directory=await fs.mkdtemp(path.join(os.tmpdir(),"editor-dead-letter-"));directories.push(directory);
    const accept=vi.fn().mockImplementation(async(_scope,payloads)=>payloads.map((payload:any)=>({heartbeat_id:payload.heartbeat_id,status:payload.heartbeat_id==="bad-original"?"permanent_rejection":"accepted",error_code:payload.heartbeat_id==="bad-original"?"invalid_metadata":undefined})));
    const create=()=>new HeartbeatBufferManager(config,{sendHeartbeat:vi.fn(),acceptJournalBatch:accept},new Logger(()=>false));
    const first=create();first.enableJournal(directory,"scope");
    await first.recordExternalFileChange("/historical/bad.ts",{event_id:"bad-original",change_kind:"modify",lines_added:1},10000);
    await first.recordExternalFileChange("/historical/good.ts",{event_id:"good-original",change_kind:"modify",lines_added:1},10001);
    expect(first.getJournalHealth()?.deadLetter).toBe(1);expect(first.getJournalHealth()?.pending).toBeGreaterThan(0);first.closeJournal();
    const recovered=create();recovered.enableJournal(directory,"scope");
    accept.mockClear();await recovered.flushAllBuffers("shutdown",900000);
    expect(accept).not.toHaveBeenCalled();expect(recovered.getJournalHealth()?.deadLetter).toBe(1);expect(recovered.getJournalHealth()?.pending).toBeGreaterThan(0);recovered.closeJournal();
  });
  it("replays the original ID, timestamp and payload after the CLI response is lost",async()=>{
    const directory=await fs.mkdtemp(path.join(os.tmpdir(),"editor-durable-"));directories.push(directory);
    const accept=vi.fn().mockRejectedValueOnce(new Error("response lost")).mockImplementation(async(_scope,payloads)=>payloads.map((payload:any)=>({heartbeat_id:payload.heartbeat_id,status:"duplicate"})));
    const cli={sendHeartbeat:vi.fn(),acceptJournalBatch:accept};
    const first=new HeartbeatBufferManager(config,cli,new Logger(()=>false));first.enableJournal(directory,"original-scope");
    await first.recordExternalFileChange("/historical/project/file.ts",{event_id:"original-event",change_kind:"modify",lines_added:2,lines_deleted:1},10000,"historical-project");
    expect(first.getJournalHealth()?.pending).toBe(1);
    const original=structuredClone(accept.mock.calls[0][1]);first.closeJournal();
    const recovered=new HeartbeatBufferManager(config,cli,new Logger(()=>false));recovered.enableJournal(directory,"original-scope");
    await recovered.flushAllBuffers("shutdown",900000);
    expect(accept.mock.calls[1][1]).toEqual(original);
    expect(cli.sendHeartbeat).not.toHaveBeenCalled();expect(recovered.getJournalHealth()?.pending).toBe(0);recovered.closeJournal();
  });
  it("retains other scopes unless an owner-verified recovery directory is supplied",async()=>{
    const directory=await fs.mkdtemp(path.join(os.tmpdir(),"editor-scope-"));directories.push(directory);
    const old=path.join(directory,"old");const current=path.join(directory,"new");
    const failed=vi.fn().mockRejectedValue(new Error("offline"));const producer=new HeartbeatBufferManager(config,{sendHeartbeat:vi.fn(),acceptJournalBatch:failed},new Logger(()=>false));producer.enableJournal(old,"old-scope");
    await producer.recordExternalFileChange("/historical/file.ts",{event_id:"old-event",change_kind:"modify",lines_added:1},10000);producer.closeJournal();
    const accept=vi.fn().mockImplementation(async(_scope,payloads)=>payloads.map((payload:any)=>({heartbeat_id:payload.heartbeat_id,status:"accepted"})));
    const unrelated=new HeartbeatBufferManager(config,{sendHeartbeat:vi.fn(),acceptJournalBatch:accept},new Logger(()=>false));unrelated.enableJournal(current,"other-account");await unrelated.flushAllBuffers("shutdown",900000);expect(accept).not.toHaveBeenCalled();unrelated.closeJournal();
    const owner=new HeartbeatBufferManager(config,{sendHeartbeat:vi.fn(),acceptJournalBatch:accept},new Logger(()=>false));owner.enableJournal(current,"verified-new-key",[old]);await owner.flushAllBuffers("shutdown",900000);
    expect(accept).toHaveBeenCalledWith("verified-new-key",expect.arrayContaining([expect.objectContaining({heartbeat_id:"old-event",time:10})]));owner.closeJournal();
  });
});

describe("journal collector ownership", () => {
  it("only closes a verified empty predecessor, preserving concurrent windows and unresolved evidence", async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), "editor-ownership-"));
    directories.push(directory);
    const scope = "a".repeat(64);
    const root = path.join(directory, "health");
    const journals = path.join(directory, "journals");
    await fs.mkdir(path.join(root, scope), { recursive: true });
    const open = () => {
      const manager = new HeartbeatBufferManager(config, { sendHeartbeat: vi.fn() }, new Logger(() => false));
      manager.enableJournal(journals, scope);
      return manager;
    };
    const save = async (id: string, pending = 0, dead = 0, owner = scope) =>
      fs.writeFile(path.join(root, scope, id + ".json"), JSON.stringify({
        schema_version: 1, scope_id: owner, collector_id: id,
        health: {status:"ready", pending, dead_letter:dead, last_observed_at:"2026-01-01T00:00:00Z"}
      }));
    const [old, live, pending, dead, foreign] = [open(), open(), open(), open(), open()];
    await save(old.journalCollectorId);
    await save(live.journalCollectorId);
    await save(pending.journalCollectorId, 2);
    await save(dead.journalCollectorId, 0, 1);
    await save(foreign.journalCollectorId, 0, 0, "b".repeat(64));
    await save("9206143c-6048-4ff5-ba34-491672161e22");
    for (const manager of [old, pending, dead, foreign]) manager.closeJournal();
    const current = open();
    const stop = vi.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValue(undefined);
    await expect(current.closeRecoveredCollectors(root, stop)).rejects.toThrow("offline");
    await current.closeRecoveredCollectors(root, stop);
    await current.closeRecoveredCollectors(root, stop);
    expect(stop.mock.calls).toEqual([[old.journalCollectorId], [old.journalCollectorId]]);
    current.closeJournal();
    live.closeJournal();
  });
});
