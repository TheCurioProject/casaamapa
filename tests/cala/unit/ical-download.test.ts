import { EventEmitter } from "node:events";
import { Readable } from "node:stream";
import type { LookupFunction } from "node:net";
import { beforeEach, expect, test, vi } from "vitest";
import { fetchCalendar } from "@/lib/cala/connectors/ical-feed";

const { lookup, request } = vi.hoisted(() => ({ lookup: vi.fn(), request: vi.fn() }));
vi.mock("node:dns/promises", () => ({ lookup }));
vi.mock("node:https", () => ({ request }));

const feed = "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nEND:VCALENDAR\r\n";
const hostname = "calendar.example.com";

function response(statusCode: number, headers: Record<string, string> = {}) {
  return Object.assign(Readable.from([Buffer.from(feed)]), { statusCode, headers });
}

function peer(send: () => ReturnType<typeof response>) {
  request.mockImplementation((_url, _options, callback) => {
    return Object.assign(new EventEmitter(), { end: () => callback(send()) });
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  lookup.mockResolvedValue([{ address: "8.8.8.8", family: 4 }]);
});

test("Node opens HTTPS with the original server name and the validated DNS address", async () => {
  peer(() => response(200));
  await expect(fetchCalendar(`https://${hostname}/example.ics`)).resolves.toBe(feed);
  const [url, options] = request.mock.calls[0] as [URL, { lookup: LookupFunction; agent: boolean }];
  expect(url.hostname).toBe(hostname);
  expect(options.agent).toBe(false);
  const resolved = vi.fn();
  options.lookup(url.hostname, {}, resolved);
  expect(resolved).toHaveBeenCalledWith(null, "8.8.8.8", 4);
  expect(lookup).toHaveBeenCalledTimes(1);
});

test("a DNS answer containing a private address never opens an HTTPS socket", async () => {
  lookup.mockResolvedValue([{ address: "8.8.8.8", family: 4 }, { address: "fd00::1", family: 6 }]);
  await expect(fetchCalendar(`https://${hostname}/example.ics`)).rejects.toMatchObject({ code: "INVALID_CALENDAR_URL" });
  expect(request).not.toHaveBeenCalled();
});

test("a partial HTTP response is rejected even if it contains calendar markers", async () => {
  peer(() => response(206));
  await expect(fetchCalendar(`https://${hostname}/example.ics`)).rejects.toMatchObject({ code: "CALENDAR_UNREACHABLE" });
});

test("a passing failure of the channel is tried once more, a dead link is not", async () => {
  let calls = 0;
  peer(() => response(++calls === 1 ? 503 : 200));
  await expect(fetchCalendar(`https://${hostname}/example.ics`)).resolves.toBe(feed);
  expect(calls).toBe(2);
  calls = 0;
  peer(() => { calls++; return response(503); });
  await expect(fetchCalendar(`https://${hostname}/example.ics`)).rejects.toMatchObject({ code: "CALENDAR_UNREACHABLE" });
  expect(calls).toBe(2);
  calls = 0;
  peer(() => { calls++; return response(404); });
  await expect(fetchCalendar(`https://${hostname}/example.ics`)).rejects.toMatchObject({ code: "CALENDAR_NOT_FOUND" });
  expect(calls).toBe(1);
});
