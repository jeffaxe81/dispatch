import { describe, expect, it } from "vitest";
import {
  parseWorkspaceWidgetSettings,
  workspaceWidgetInstanceSchema,
  workspaceWidgetTypes,
} from "./workspaceLayout";

describe("D-010C workspace widget contract", () => {
  it("includes the nine D-010C widget types in the closed catalog", () => {
    expect(workspaceWidgetTypes).toEqual(expect.arrayContaining([
      "kanban",
      "incident-detail",
      "resources",
      "sla-alerts",
      "neo-communication",
      "operational-timeline",
      "dynamic-form",
      "configurable-dashboard",
      "authorized-iframe",
    ]));
  });

  it("still rejects arbitrary widget types", () => {
    expect(() => workspaceWidgetInstanceSchema.parse({
      instanceId: "bad",
      type: "remote-component",
      x: 0,
      y: 0,
      w: 4,
      h: 4,
      settings: {},
    })).toThrow();
  });

  it("preserves settings for the six pre-D-010C widget types", () => {
    expect(parseWorkspaceWidgetSettings("operational-map", { zoom: 14, layer: "teams" })).toEqual({ zoom: 14, layer: "teams" });
    expect(workspaceWidgetInstanceSchema.parse({
      instanceId: "map-legacy",
      type: "operational-map",
      x: 0,
      y: 0,
      w: 8,
      h: 6,
      settings: { zoom: 14, layer: "teams" },
    }).settings).toEqual({ zoom: 14, layer: "teams" });
  });

  it("normalizes safe defaults and rejects unknown keys", () => {
    expect(parseWorkspaceWidgetSettings("kanban", {})).toEqual({ statuses: [], priorities: [] });
    expect(parseWorkspaceWidgetSettings("incident-detail", {})).toEqual({ compact: false });
    expect(parseWorkspaceWidgetSettings("resources", {})).toEqual({ includeVehicles: true });
    expect(parseWorkspaceWidgetSettings("sla-alerts", {})).toEqual({ limit: 50, eventKinds: [], deliveryStatuses: [] });
    expect(parseWorkspaceWidgetSettings("neo-communication", {})).toEqual({ applicationId: "neo-interact" });
    expect(parseWorkspaceWidgetSettings("operational-timeline", {})).toEqual({ mode: "summary" });
    expect(parseWorkspaceWidgetSettings("dynamic-form", {})).toEqual({});
    expect(parseWorkspaceWidgetSettings("configurable-dashboard", {})).toEqual({ metricKeys: [] });
    expect(() => parseWorkspaceWidgetSettings("authorized-iframe", { applicationId: "neo-interact", src: "https://evil.invalid" })).toThrow();
  });

  it("validates bounded D-010C settings", () => {
    expect(parseWorkspaceWidgetSettings("sla-alerts", { limit: 100, eventKinds: ["overdue"], taskId: 7 }))
      .toEqual({ limit: 100, eventKinds: ["overdue"], deliveryStatuses: [], taskId: 7 });
    expect(() => parseWorkspaceWidgetSettings("sla-alerts", { limit: 0 })).toThrow();
    expect(() => parseWorkspaceWidgetSettings("sla-alerts", { limit: 101 })).toThrow();
    expect(() => parseWorkspaceWidgetSettings("sla-alerts", { deliveryStatuses: ["sent"] })).toThrow();
    expect(() => parseWorkspaceWidgetSettings("sla-alerts", { assigneeUserId: 0 })).toThrow();
    expect(() => parseWorkspaceWidgetSettings("sla-alerts", { unknownKey: true })).toThrow();
    // Legacy occurrence-age threshold still loads from persisted layouts, never consumed.
    expect(parseWorkspaceWidgetSettings("sla-alerts", { riskMinutes: 30 }))
      .toEqual({ limit: 50, eventKinds: [], deliveryStatuses: [] });
    expect(() => parseWorkspaceWidgetSettings("sla-alerts", { riskMinutes: -1 })).toThrow();
    expect(parseWorkspaceWidgetSettings("authorized-iframe", { applicationId: "neo-interact" })).toEqual({ applicationId: "neo-interact" });
  });
});
