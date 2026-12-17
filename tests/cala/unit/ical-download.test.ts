import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { fetchCalendar } from "@/lib/cala/connectors/ical-feed";

const { lookup } = vi.hoisted(() => ({ lookup: vi.fn() }));
vi.mock("node:dns/promises", () => ({ lookup }));

const feed = "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nEND:VCALENDAR\r\n";
const url = "https://calendar.example.com/example.ics";
const request = vi.fn();
const answer = (...statuses: number[]) => {
  for (const status of statuses) request.mockImplementationOnce(async () => new Response(feed, { status }));
};

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal("fetch", request);
  vi.spyOn(console, "error").mockImplementation(() => {});
  lookup.mockResolvedValue([{ address: "8.8.8.8", family: 4 }]);
});
afterEach(() => vi.unstubAllGlobals());

test("a public calendar is downloaded", async () => {
  answer(200);
  await expect(fetchCalendar(url)).resolves.toBe(feed);
});

test("a DNS answer containing a private address is never requested", async () => {
  lookup.mockResolvedValue([{ address: "8.8.8.8", family: 4 }, { address: "fd00::1", family: 6 }]);
  await expect(fetchCalendar(url)).rejects.toMatchObject({ code: "INVALID_CALENDAR_URL" });
  expect(request).not.toHaveBeenCalled();
});

test("a redirect to a private address is never followed", async () => {
  request.mockResolvedValueOnce(new Response(null, { status: 302, headers: { location: "https://169.254.169.254/" } }));
  await expect(fetchCalendar(url)).rejects.toMatchObject({ code: "INVALID_CALENDAR_URL" });
  expect(request).toHaveBeenCalledTimes(1);
});

test("a partial HTTP response is rejected even if it contains calendar markers", async () => {
  answer(206);
  await expect(fetchCalendar(url)).rejects.toMatchObject({ code: "CALENDAR_UNREACHABLE" });
});

test("a passing failure of the channel is tried once more, a dead link is not", async () => {
  answer(503, 200);
  await expect(fetchCalendar(url)).resolves.toBe(feed);
  request.mockRejectedValueOnce(new TypeError("fetch failed"));
  answer(200);
  await expect(fetchCalendar(url)).resolves.toBe(feed);
  answer(503, 503);
  await expect(fetchCalendar(url)).rejects.toMatchObject({ code: "CALENDAR_UNREACHABLE" });
  request.mockClear();
  answer(404);
  await expect(fetchCalendar(url)).rejects.toMatchObject({ code: "CALENDAR_NOT_FOUND" });
  expect(request).toHaveBeenCalledTimes(1);
});
