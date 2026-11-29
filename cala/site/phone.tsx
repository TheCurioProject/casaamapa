import type { ReactNode } from "react";

/** The device. Everything inside is sized in --u, so it scales as one piece. */
export function PhoneFrame({
  children,
  label,
  clock = "9:41",
  island,
  dark = false,
}: {
  children: ReactNode;
  label: string;
  clock?: ReactNode;
  island?: ReactNode;
  /** Light status bar, for dark screens. */
  dark?: boolean;
}) {
  return (
    <div className="phone" role="img" aria-label={label}>
      <i className="phone-key k1" />
      <i className="phone-key k2" />
      <i className="phone-key k3" />
      <div className="phone-glass">
        <div className={`phone-screen ${dark ? "dark" : ""}`}>
          <div className="ps-status">
            <span className="ps-clock">{clock}</span>
            <span className="ps-signal">
              <svg viewBox="0 0 46 12" fill="currentColor">
                <rect x="0" y="7" width="3" height="5" rx="1" />
                <rect x="4.5" y="5" width="3" height="7" rx="1" />
                <rect x="9" y="2.5" width="3" height="9.5" rx="1" />
                <rect x="13.5" y="0" width="3" height="12" rx="1" opacity=".35" />
                <rect x="23" y="1" width="20" height="10" rx="3" fill="none" stroke="currentColor" opacity=".6" />
                <rect x="25" y="3" width="13" height="6" rx="1.5" />
              </svg>
            </span>
          </div>
          {children}
          {island ?? <div className="island" />}
        </div>
        <i className="phone-glare" />
      </div>
    </div>
  );
}
