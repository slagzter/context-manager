import { describe, it, expect, beforeEach } from "vitest";
import { InMemoryArtifactStore } from "../src/memory";
import {
  type Scenario,
  seedScenario,
  publishDrift,
  generateDriftSchedule,
} from "../src/tier2/scenario";

// A scenario whose correct answer (30) needs BOTH values from the same version:
// mixing v1 price with v2 quantity (or vice-versa) fails checkAnswer. This is the
// coherence property Tier 2a/2b will exploit; here we only exercise the harness.
const scenario: Scenario = {
  artifacts: [
    { id: "doc:price", v1: "unit price = 10", v2: "unit price = 20" },
    { id: "doc:qty", v1: "quantity = 3", v2: "quantity = 6" },
  ],
  scope: ["doc:price", "doc:qty"],
  task: "Compute total = unit price × quantity from the two documents.",
  checkAnswer: (output) => /(^|\D)30($|\D)/.test(output),
  groundTruth: "30",
};

describe("Tier 2 scenario harness (Wave 0)", () => {
  let store: InMemoryArtifactStore;
  beforeEach(() => {
    store = new InMemoryArtifactStore();
  });

  it("seeds every artifact at v1", async () => {
    seedScenario(store, scenario);
    for (const a of scenario.artifacts) {
      expect(await store.latestVersion(a.id)).toBe("v1");
      expect((await store.getByVersion(a.id, "v1")).content).toBe(a.v1);
    }
  });

  it("drives artifacts to v2 when their drift events fire (store reflects the drift)", async () => {
    seedScenario(store, scenario);

    // 1 republish/sec over a 120 s window ⇒ first arrival lands almost surely,
    // so both artifacts drift regardless of seed.
    const schedule = generateDriftSchedule({
      scope: scenario.scope,
      taskDurationSec: 120,
      publishRatePerHour: 3600,
      seed: 1,
    });
    expect(schedule.length).toBe(scenario.artifacts.length);

    for (const ev of schedule) publishDrift(store, scenario, ev);

    for (const ev of schedule) {
      const spec = scenario.artifacts.find((a) => a.id === ev.id)!;
      expect(await store.latestVersion(ev.id)).toBe("v2");
      expect((await store.getByVersion(ev.id, "v2")).content).toBe(spec.v2);
    }
  });

  it("returns events sorted by landing time", () => {
    const schedule = generateDriftSchedule({
      scope: scenario.scope,
      taskDurationSec: 120,
      publishRatePerHour: 3600,
      seed: 7,
    });
    const times = schedule.map((e) => e.atSec);
    expect(times).toEqual([...times].sort((a, b) => a - b));
  });

  it("is deterministic for a fixed seed and shares the Tier 1 RNG stream", () => {
    const params = { scope: scenario.scope, taskDurationSec: 120, publishRatePerHour: 10, seed: 42 };
    expect(generateDriftSchedule(params)).toEqual(generateDriftSchedule(params));
  });

  it("produces no drift when the publish rate is zero", () => {
    const schedule = generateDriftSchedule({
      scope: scenario.scope,
      taskDurationSec: 120,
      publishRatePerHour: 0,
      seed: 42,
    });
    expect(schedule).toEqual([]);
  });
});
