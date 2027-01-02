import { LEGACY_TIME_OFF_TYPES, type SprintItem, type Standup } from "@openrituals/shared";
import { describe, expect, it } from "vitest";
import { personDays, stillToCome, toComeFor } from "./personDaysLayout.js";

const sam = {
  gitlabUserId: 3,
  username: "sam",
  name: "Sam",
  pattern: [1, 1, 1, 1, 1, 0, 0],
} as unknown as Parameters<typeof personDays>[0];
const standup = (date: string, over: Partial<Standup> = {}) =>
  ({ gitlabUserId: 3, date, done: "Parser", notWorking: false, ...over }) as Standup;
const leave = (startDate: string, endDate: string, portion = "full", gitlabUserId = 3) => ({
  gitlabUserId,
  kind: "leave",
  startDate,
  endDate,
  portion,
});

describe("someone's days (#575)", () => {
  // Wed 2 Dec to Fri 11 Dec 2026. Wed 9 Dec isn't counted as missed: not one of their days.
  const range = { from: "2026-12-02", to: "2026-12-11" };
  const data = {
    types: LEGACY_TIME_OFF_TYPES,
    holidays: [{ date: "2026-12-04", name: "Founders' Day", calendarId: "c" }],
    timeOff: [
      leave("2026-12-07", "2026-12-07", "am"),
      leave("2026-12-10", "2026-12-10"),
      leave("2026-12-08", "2026-12-08", "full", 9),
    ],
  } as unknown as Parameters<typeof personDays>[1];
  const rows = (entries: Standup[]) =>
    personDays(sam, data, entries, ["2026-12-03"], range).map(
      (d) => `${d.date.slice(8)} ${d.entry ? "posted" : "-"} ${d.note ?? ""}`,
    );

  it("lists standups, missed ones and time off, latest first, and no day nobody asked for", () => {
    expect(
      rows([
        standup("2026-12-02"),
        standup("2026-12-05"), // a Saturday: shown, as they posted
        standup("2026-12-07"),
        standup("2026-12-08", { notWorking: true }),
        standup("2026-12-03", { gitlabUserId: 9 }),
      ]),
    ).toEqual([
      "10 - Leave",
      "08 - Not working",
      "07 posted Leave (morning)",
      "05 posted ",
      "04 - Off for everyone: Founders' Day",
      "03 - No standup",
      "02 posted ",
    ]);
  });
  it("lists only days off for someone who posted nothing", () => {
    expect(rows([])).toEqual(["10 - Leave", "04 - Off for everyone: Founders' Day"]);
  });
});

describe("still to come (#575)", () => {
  const p = (username: string) => ({ username, name: username, avatarUrl: null });
  const item = (iid: number, over: Partial<SprintItem> = {}) =>
    ({
      ref: `my-team/core#${iid}`,
      state: "open",
      labels: [],
      assignees: [p("sam")],
      startDate: null,
      dueDate: null,
      ...over,
    }) as unknown as SprintItem;
  it("groups open tickets nobody has started, dated ones first, Unassigned last", () => {
    const got = stillToCome(
      [
        item(1),
        item(2, { startDate: "2026-12-20" }),
        item(3, { state: "closed" }),
        item(4, { labels: ["status::In Progress"] }),
        item(5, { assignees: [p("renovate")] }),
        item(6, { assignees: [p("alex"), p("sam")] }),
        item(7, { timeSpent: 3600 }), // logged time: started
        item(8, { labels: ["blocked"] }), // blocked before anyone started
      ],
      undefined,
      ["renovate"],
    );
    expect(got.map((g) => [g.person?.username ?? null, g.items.map((i) => i.ref.at(-1))])).toEqual([
      ["alex", ["6"]],
      ["sam", ["2", "1", "8"]],
      [null, ["5"]],
    ]);
  });
  it("lists a shared ticket for each of its people", () => {
    const shared = [item(6, { assignees: [p("alex"), p("sam")] })];
    expect(toComeFor(shared, "sam")).toHaveLength(1);
    expect(toComeFor(shared, "alex")).toHaveLength(1);
    expect(toComeFor(shared, "jordan")).toHaveLength(0);
  });
});
