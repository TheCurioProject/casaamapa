import type { CSSProperties, ReactNode } from "react";
import type { ChapterId } from "@/cala/domain/help/tour";
import { Icon } from "@/cala/components/ui/primitives";
import type { AssetId } from "@/cala/assets/registry";
import { Glyph, Mark } from "@/cala/site/brand";
import { Rich, fill } from "@/cala/site/rich";
import type { Words } from "./words";

/**
 * The scenes of the welcome guide. Same rules as the landing's phone: the base
 * style is the final state, keyframes say where it comes from, every beat is a
 * CSS animation with its own second (--at), and only transform, opacity and
 * clip-path move. The important part sits in the upper half of the screen:
 * phones show the device cut at the bottom.
 */
export type Me = { name: string; property: string };
type Props = { w: Words; me: Me };

const at = (seconds: number, extra: Record<string, string | number> = {}) =>
  ({ "--at": `${seconds}s`, ...extra }) as CSSProperties;
const Tap = ({ x, y, s }: { x: string; y: string; s: number }) => (
  <i className="tr-tap" style={at(s, { left: x, top: y })} />
);
const Swap = ({ a, b, s }: { a: string; b: string; s: number }) => (
  <span className="tr-swap" style={at(s)}>
    <i>{a}</i>
    <i>{b}</i>
  </span>
);

/** The header of the panel on a phone: section, property, search and bell. */
function Bar({ title, me, children }: { title: string; me: Me; children?: ReactNode }) {
  return (
    <header className="tr-bar">
      <i className="tr-dot">
        <Mark />
      </i>
      <span>
        <small>{title}</small>
        <b>{me.property}</b>
      </span>
      <i className="tr-round">
        <Icon name="search" />
      </i>
      <i className="tr-round">
        <Icon name="notification" />
      </i>
      {children}
    </header>
  );
}

function Property({ w, me }: Props) {
  const t = w.inventory;
  const rooms: [string, number, AssetId, number][] = [
    [w.rooms[0], 2, "bed", 0],
    [w.rooms[1], 2, "bed", 1.6],
    [w.rooms[3], 4, "cabin", 2.1],
    [w.rooms[4], 3, "door", 2.6],
  ];
  return (
    <>
      <Bar title={t.title} me={me} />
      <div className="tr-units">
        {rooms.map(([name, guests, icon, s]) => (
          <div key={name} className={s ? "tr-unit new" : "tr-unit"} style={at(s)}>
            <i>
              <Icon name={icon} />
            </i>
            <b>{name}</b>
            <small>{fill(t.guests, { n: guests })}</small>
          </div>
        ))}
      </div>
      <div className="tr-add">
        <Glyph name="plus" /> {t.add}
        <Tap x="30%" y="55%" s={0.5} />
      </div>
      <p className="tr-label">{t.settings}</p>
      <div className="tr-rows">
        {t.rows.map(([name, value], i) => (
          <div key={name} style={at(3.9 + i * 0.5)}>
            <span>{name}</span>
            <b>{value}</b>
            <i>
              <Glyph name="check" />
            </i>
          </div>
        ))}
        <div style={at(6)} className="rate">
          <span>{t.rate}</span>
          <b>$2,400</b>
          <i>
            <Glyph name="check" />
          </i>
        </div>
      </div>
    </>
  );
}

function Home({ w, me }: Props) {
  const t = w.home;
  return (
    <>
      <Bar title={t.title} me={me}>
        <i className="tr-spot pick" style={at(3.2)} />
        <i className="tr-spot find" style={at(5.8)} />
      </Bar>
      <p className="tr-hello">{fill(t.hello, { name: me.name })}</p>
      <div className="tr-kpis">
        {["3", "2", "5", "$4,800"].map((value, i) => (
          <div key={value} style={at(0.5 + i * 0.16)}>
            <small>{t.kpis[i]}</small>
            <b>{value}</b>
          </div>
        ))}
        <i className="tr-spot all" style={at(0.9)} />
      </div>
      <p className="tr-label">{t.attention}</p>
      {t.list.map(([title, text], i) => (
        <div key={title} className="tr-line" style={at(1.3 + i * 0.2)}>
          <i className={i ? "clay" : ""}>
            <Icon name={i ? "payment" : "housekeeping"} />
          </i>
          <span>
            <b>{title}</b>
            <small>{text}</small>
          </span>
        </div>
      ))}
      <p className="tr-label">{t.arriving}</p>
      {t.guests.map(([initials, name, text], i) => (
        <div key={name} className="tr-line" style={at(1.7 + i * 0.2)}>
          <i className="face">{initials}</i>
          <span>
            <b>{name}</b>
            <small>{text}</small>
          </span>
        </div>
      ))}
    </>
  );
}

function Calendar({ w, me }: Props) {
  const t = w.calendar;
  const rows: [string, [string, number, number, string][]][] = [
    [
      w.rooms[0],
      [
        ["c1", 0, 2, "Mar"],
        ["c3", 4, 3, "Diego · Expedia"],
      ],
    ],
    [w.rooms[1], [["c1", 5, 2, "Leo"]]],
    [w.rooms[2], [["c3", 1, 4, "Sofía · Airbnb"]]],
    [
      w.rooms[3],
      [
        ["c4", 0, 1, ""],
        ["c2", 5, 2, "Ríos"],
      ],
    ],
    [w.rooms[4], [["c2", 2, 3, `Luis · ${w.direct}`]]],
  ];
  return (
    <>
      <Bar title={t.title} me={me} />
      <div className="tr-cal">
        <div className="tr-cal-head">
          <span />
          {w.days.map((d, i) => (
            <span key={i} className={i === 1 ? "on" : ""}>
              {d}
              <b>{13 + i}</b>
            </span>
          ))}
        </div>
        {rows.map(([name, bars], r) => (
          <div key={name} className="tr-row">
            <span>{name}</span>
            <div>
              {bars.map(([c, l, n, text]) => (
                <i key={l} className={`tr-stay ${c}`} style={at(0.1 + r * 0.06, { "--l": l, "--w": n })}>
                  {text}
                </i>
              ))}
              {r === 1 && (
                <>
                  <i className="tr-range" style={{ "--l": 1, "--w": 3 } as CSSProperties} />
                  <i className="tr-stay c5 tr-mine" style={{ "--l": 1, "--w": 3 } as CSSProperties}>
                    <span>{t.guest}</span>
                  </i>
                  <i className="tr-finger" style={{ "--l": 1, "--w": 3 } as CSSProperties} />
                </>
              )}
              {r === 3 && <i className="tr-hole" style={{ "--l": 1, "--w": 3 } as CSSProperties} />}
            </div>
          </div>
        ))}
        <div className="tr-sheet">
          <b>
            <Icon name="reservation" /> {t.sheet[0]}
            <Tap x="34%" y="60%" s={3.1} />
          </b>
          <span>
            <Icon name="block-room" /> {t.sheet[1]}
          </span>
        </div>
      </div>
      <div className="tr-opening">
        <p>{t.hint}</p>
        <div className="tr-open">
          <span>
            <b>{t.stay[0]}</b>
            <small>{t.stay[1]}</small>
          </span>
          <em>
            <Swap a={t.checkIn} b={t.inHouse} s={9.9} />
            <Tap x="50%" y="60%" s={9} />
          </em>
        </div>
      </div>
      <p className="tr-label">{w.home.arriving}</p>
      {w.home.guests.map(([initials, name, text], i) => (
        <div key={name} className="tr-line" style={at(0.5 + i * 0.15)}>
          <i className="face">{initials}</i>
          <span>
            <b>{name}</b>
            <small>{text}</small>
          </span>
        </div>
      ))}
    </>
  );
}

function Channels({ w, me }: Props) {
  const t = w.channels;
  return (
    <>
      <Bar title={t.title} me={me} />
      <div className="tr-card">
        <div className="tr-card-head">
          <b>{t.room}</b>
          <em className="tr-pill" style={at(3.9)}>
            <Glyph name="check" /> {t.synced}
          </em>
        </div>
        <small>{t.paste}</small>
        <span className="tr-input">
          <i className="tr-typed">airbnb.mx/calendar/ical/8f2…</i>
        </span>
        <span className="tr-btn">
          {t.button}
          <Tap x="50%" y="60%" s={2.1} />
        </span>
      </div>
      <p className="tr-label">{t.bookings}</p>
      <div className="tr-strip">
        {(
          [
            [0, 3, "c1", 3.1],
            [4, 4, "c3", 3.35],
            [10, 3, "c1", 3.6],
          ] as const
        ).map(([l, n, c, s]) => (
          <i key={l} className={c} style={at(s, { "--l": l, "--w": n })} />
        ))}
      </div>
      <div className="tr-card own">
        <small>{t.own}</small>
        <span className="tr-input">
          <i>calapms.com/api/cala/ical/…</i>
          <em>
            <Swap a={t.copy} b={t.copied} s={5.9} />
            <Tap x="50%" y="60%" s={5} />
          </em>
        </span>
      </div>
      <p className="tr-label">{t.others}</p>
      {t.list.map(([name, text], i) => (
        <div key={name} className="tr-line" style={at(0.4 + i * 0.15)}>
          <i>
            <Icon name="sync" />
          </i>
          <span>
            <b>{name}</b>
            <small>{text}</small>
          </span>
        </div>
      ))}
    </>
  );
}

function Messages({ w }: Props) {
  const t = w.inbox;
  return (
    <>
      <header className="tr-bar chat">
        <i className="tr-face">SR</i>
        <span>
          <small>{t.stay}</small>
          <b>{t.guest}</b>
        </span>
      </header>
      <div className="tr-chat">
        <span className="tr-typing" style={at(0.4)}>
          <i />
          <i />
          <i />
        </span>
        <span className="in" style={at(1.5)}>
          {t.question}
        </span>
        <span className="out" style={at(4)}>
          {t.answer}
        </span>
        <em style={at(4.5)}>
          {t.sent} <Glyph name="double" />
        </em>
      </div>
      <div className="tr-chips" style={at(2)}>
        <span>{t.templates[0]}</span>
        <span className="pick" style={at(3.3)}>
          {t.templates[1]}
          <Tap x="50%" y="60%" s={2.6} />
        </span>
        <span>{t.templates[2]}</span>
      </div>
      <p className="tr-label">{t.booking}</p>
      <dl className="tr-facts">
        {t.rows.map(([name, value]) => (
          <div key={name}>
            <dt>{name}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
      <div className="tr-compose">
        {t.write}
        <i>
          <Glyph name="up" />
        </i>
      </div>
    </>
  );
}

function Team({ w, me }: Props) {
  const t = w.team;
  return (
    <>
      <Bar title={t.title} me={me} />
      <div className="tr-people">
        {["CR", "LM", "JP"].map((initials, i) => (
          <div key={initials} style={at(0.5 + i * 0.55)}>
            <i className={`p${i}`}>{initials}</i>
            <span>{t.roles[i]}</span>
            <em style={at(1.1 + i * 0.55)}>
              <Glyph name="check" /> {t.joined}
            </em>
          </div>
        ))}
      </div>
      <p className="tr-label">{t.rooms}</p>
      <div className="tr-clean">
        {w.rooms.slice(0, 3).map((name, i) => (
          <div key={name} className={i === 1 ? "dirty" : ""} style={at(0.3 + i * 0.1)}>
            <b>{name}</b>
            <small>{i === 1 ? <Swap a={t.dirty} b={t.clean} s={4.1} /> : i ? t.clean : t.inspected}</small>
          </div>
        ))}
        <Tap x="50%" y="55%" s={3.2} />
      </div>
      <p className="tr-label">{t.tasks}</p>
      <div className="tr-tasks">
        {t.list.map((task, i) => (
          <div key={task} style={at(6 + i * 1.1)}>
            <i />
            <span>{task}</span>
            <Tap x="9%" y="55%" s={5.2 + i * 1.1} />
          </div>
        ))}
      </div>
    </>
  );
}

function Money({ w, me }: Props) {
  const t = w.money;
  return (
    <>
      <Bar title={t.title} me={me} />
      <div className="tr-rates">
        {w.days.map((d, i) => (
          <small key={i}>{d}</small>
        ))}
        {Array.from({ length: 14 }, (_, i) => (
          <span key={i} className={i === 5 ? "hot" : i % 7 > 4 ? "end" : ""} style={at(0.1 + i * 0.03)}>
            <small>{13 + i}</small>
            {i === 5 ? <Swap a="2,400" b="2,900" s={1.9} /> : <b>{i % 7 > 4 ? "2,400" : "1,900"}</b>}
            {i === 5 && <Tap x="50%" y="60%" s={0.9} />}
          </span>
        ))}
        <em style={at(2.8)}>{t.rule}</em>
      </div>
      <div className="tr-card folio">
        <div className="tr-card-head">
          <b>{t.folio}</b>
          <span>
            <small>{t.balance}</small> <Swap a="$4,800" b="$0" s={5} />
          </span>
        </div>
        <span className="tr-meter">
          <i />
        </span>
        <span className="tr-btn pay">
          {t.pay}
          <Tap x="50%" y="60%" s={4.1} />
        </span>
      </div>
      <p className="tr-label">
        {t.income} <b>$84,300</b>
      </p>
      <div className="tr-income">
        {[34, 52, 44, 66, 58, 78, 96].map((v, i) => (
          <i key={i} style={at(6.7 + i * 0.09, { height: `${v}%` })} />
        ))}
      </div>
    </>
  );
}

function Pocket({ w }: Props) {
  const t = w.pocket;
  return (
    <div className="tr-lock">
      <p className="tr-clock">19:30</p>
      <div className="tr-apps">
        {Array.from({ length: 8 }, (_, i) => (
          <span key={i}>
            {i === 2 && (
              <b>
                <Mark />
              </b>
            )}
          </span>
        ))}
      </div>
      {t.pushes.map(([title, text], i) => (
        <div key={title} className="tr-push" style={at(3 + i * 0.8)}>
          <i>
            <Icon name={(["reservation", "arrival", "check"] as const)[i]} />
          </i>
          <span>
            <b>{title}</b>
            {text}
          </span>
        </div>
      ))}
    </div>
  );
}

function Night({ w }: Props) {
  return (
    <div className="tr-night">
      <i className="tr-moon" />
      <strong>
        <Rich>{w.night.title}</Rich>
      </strong>
      <ul>
        {w.night.list.map((line, i) => (
          <li key={line} style={at(0.9 + i * 0.4)}>
            <i>
              <Glyph name="check" />
            </i>
            {line}
          </li>
        ))}
      </ul>
      <span className="tr-swell a" />
      <span className="tr-swell b" />
    </div>
  );
}

const scenes: Partial<Record<ChapterId, (props: Props) => ReactNode>> = {
  property: Property,
  home: Home,
  calendar: Calendar,
  channels: Channels,
  messages: Messages,
  team: Team,
  money: Money,
  pocket: Pocket,
  done: Night,
};
export function Scene({ id, ...props }: Props & { id: ChapterId }) {
  const View = scenes[id];
  return View ? <View {...props} /> : null;
}

/** Tab of the bar that is lit in each scene (none: the bar hides). */
export const tabOf: Partial<Record<ChapterId, number>> = {
  property: 4,
  home: 0,
  calendar: 1,
  channels: 4,
  messages: 2,
  team: 4,
  money: 4,
};
export const tabIcons: AssetId[] = ["home", "calendar", "inbox", "reservation", "more"];

type Spot = "l1" | "l2" | "l3" | "r1" | "r2" | "r3";
const Sat = ({
  spot,
  s,
  icon,
  tone = "",
  text,
}: {
  spot: Spot;
  s: number;
  icon: AssetId;
  tone?: string;
  text: string[];
}) => (
  <div className={`tr-sat ${spot}`} style={at(s)}>
    <i className={tone}>
      <Icon name={icon} />
    </i>
    <span>
      <b>{text[0]}</b>
      <small>{text[1]}</small>
    </span>
  </div>
);

/** What happens around the phone while the scene plays. */
export function Satellites({ id, w }: { id: ChapterId; w: Words }) {
  if (id === "property")
    return (
      <>
        <Sat spot="r1" s={2.4} icon="cabin" tone="clay" text={w.inventory.added} />
        <Sat spot="l2" s={5.2} icon="check" text={w.inventory.saved} />
      </>
    );
  if (id === "home")
    return (
      <>
        <Sat spot="l2" s={1.5} icon="notification" tone="clay" text={w.home.bell} />
        <div className="tr-sat r1 find" style={at(6)}>
          <span className="tr-search">
            <Icon name="search" />
            <b>{w.home.typed}</b>
            <kbd>⌘K</kbd>
          </span>
          <span className="tr-found" style={at(7)}>
            <i>AL</i>
            <span>
              <b>{w.home.found[0]}</b>
              <small>{w.home.found[1]}</small>
            </span>
          </span>
        </div>
      </>
    );
  if (id === "calendar") return <Sat spot="r2" s={7.7} icon="move-reservation" text={w.calendar.moved} />;
  if (id === "channels")
    return (
      <>
        {["Airbnb", "Booking.com", "Vrbo", "Expedia"].map((name, i) => (
          <span key={name} className={`tr-channel n${i}`} style={at(0.3 + i * 0.14, { "--i": i })}>
            {name}
            <i className="go" />
            <i className="back" />
          </span>
        ))}
        <Sat spot="r3" s={7.4} icon="message" tone="clay" text={w.channels.message} />
      </>
    );
  if (id === "messages")
    return (
      <div className="tr-mails">
        {w.inbox.mails.map(([what, when], i) => (
          <div key={what} style={at(5.7 + i * 1)}>
            <i>
              <Icon name="email" />
            </i>
            <span>
              <small>{when}</small>
              <b>{what}</b>
            </span>
            <em>
              <Glyph name="check" />
            </em>
          </div>
        ))}
      </div>
    );
  if (id === "team")
    return (
      <>
        <Sat spot="l1" s={0.8} icon="email" tone="ink" text={w.team.invite} />
        <Sat spot="r2" s={4.3} icon="clean-room" text={w.team.ready} />
      </>
    );
  if (id === "money")
    return (
      <>
        <Sat spot="r1" s={2.3} icon="rates" tone="clay" text={w.money.night} />
        <Sat spot="l2" s={5.2} icon="payment" text={w.money.paid} />
        <Sat spot="r3" s={8} icon="download" tone="ink" text={w.money.csv} />
      </>
    );
  if (id === "pocket")
    return (
      <div className="tr-help">
        <span className="tr-help-button" style={at(5.8)}>
          <i>
            <Icon name="help" />
          </i>
          {w.pocket.assistant}
          <Tap x="26px" y="60%" s={6.2} />
        </span>
        <div className="tr-help-menu">
          {w.pocket.menu.map((name, i) => (
            <span key={name} style={at(7.1 + i * 0.16)}>
              <Icon name={(["light-mode", "search", "property"] as const)[i]} />
              {name}
            </span>
          ))}
        </div>
      </div>
    );
  return null;
}
