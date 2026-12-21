import { describe, expect, it } from "vitest";
import { createAssetContextRequestScope } from "./assetContextRequestScope";

describe("Asset context request ownership", () => {
  it("refuses simultaneous reads and writes until the active ticket settles", () => {
    const scope = createAssetContextRequestScope();
    const read = scope.begin("read")!;
    expect(scope.begin("read")).toBeNull();
    expect(scope.begin("link")).toBeNull();
    expect(scope.finish(read)).toBe(true);
    expect(scope.begin("link")).not.toBeNull();
  });

  it("invalidates a superseded read without clearing the newer request", () => {
    const scope = createAssetContextRequestScope();
    const old = scope.begin("read")!;
    expect(scope.invalidateRead()).toBe(true);
    const current = scope.begin("read")!;
    expect(scope.isCurrent(old)).toBe(false);
    expect(scope.finish(old)).toBe(false);
    expect(scope.isCurrent(current)).toBe(true);
    expect(scope.finish(current)).toBe(true);
  });

  it("locks the context against query edits and duplicate writes while linking", () => {
    const scope = createAssetContextRequestScope();
    const link = scope.begin("link")!;
    expect(scope.invalidateRead()).toBe(false);
    expect(scope.begin("read")).toBeNull();
    expect(scope.begin("link")).toBeNull();
    expect(scope.isCurrent(link)).toBe(true);
    expect(scope.finish(link)).toBe(true);
    expect(scope.invalidateRead()).toBe(true);
  });

  it("invalidates acknowledgements on reset even if the scope starts another operation", () => {
    const scope = createAssetContextRequestScope();
    const old = scope.begin("link")!;
    scope.reset();
    const current = scope.begin("link")!;
    expect(scope.isCurrent(old)).toBe(false);
    expect(scope.finish(old)).toBe(false);
    expect(scope.isCurrent(current)).toBe(true);
  });

  it("never accepts a ticket from another occurrence's scope", () => {
    const original = createAssetContextRequestScope();
    const next = createAssetContextRequestScope();
    const oldTicket = original.begin("link")!;
    const newTicket = next.begin("link")!;
    expect(next.isCurrent(oldTicket)).toBe(false);
    expect(next.finish(oldTicket)).toBe(false);
    expect(next.isCurrent(newTicket)).toBe(true);
  });
});
