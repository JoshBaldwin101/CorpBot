import { Info } from "lucide-react";
import { useState } from "react";
import { Modal } from "../ui";
import { apiDelete, apiSend } from "../../lib/api";
import { confirmedConsent } from "../../lib/cargo-consent";

export function ImageScan({
  guildId,
  readingAvailable,
  accepted,
  onSaved,
}: {
  guildId: string;
  readingAvailable: boolean;
  accepted: boolean;
  onSaved: () => void;
}) {
  const [info, setInfo] = useState(false);
  const [consentOpen, setConsentOpen] = useState(false);
  const [ageOk, setAgeOk] = useState(false);
  const [busy, setBusy] = useState(false);
  const on = confirmedConsent({ accepted }, false);
  if (!readingAvailable) return null;
  return (
    <div className="cargo-scan">
      <div className="cargo-scan-row">
        <span>Image scan</span>
        <button className="linkish cargo-scan-info" type="button" aria-label="About image scanning" onClick={() => setInfo(true)}>
          <Info size={16} aria-hidden="true" />
        </button>
        <button
          type="button"
          className={`cargo-toggle ${on ? "on" : ""}`}
          role="switch"
          aria-checked={on}
          aria-label="Image scan"
          disabled={busy}
          onClick={() => {
            if (on) {
              setBusy(true);
              void apiDelete(`/api/guilds/${guildId}/cargo/consent`)
                .then(() => onSaved())
                .finally(() => setBusy(false));
              return;
            }
            setAgeOk(false);
            setConsentOpen(true);
          }}
        >
          <span>{on ? "On" : "Off"}</span>
        </button>
      </div>
      <Modal open={info} title="Image scan" onClose={() => setInfo(false)}>
        <p>Image scan reads distance calculator and cargo gauge screenshots and fills in those values when the reading is certain.</p>
        <p>Only calculator and gauge photos are eligible, and only after you confirm the photo category.</p>
        <p>Those screenshots, including anything visible in them, are sent to OpenAI. CorpBot does not add names, IDs or server details. OpenAI may keep abuse logs for up to 30 days.</p>
        <p>
          You can turn scanning off at any time. See <a href="/privacy">Privacy</a>.
        </p>
      </Modal>
      <Modal open={consentOpen} title="Turn on image scan" onClose={() => setConsentOpen(false)}>
        <p>Calculator and gauge screenshots, including anything visible in them, are sent to OpenAI. CorpBot does not add names, IDs or server details. OpenAI may keep abuse logs for up to 30 days.</p>
        <label className="field check cargo-declare">
          <input type="checkbox" checked={ageOk} onChange={(event) => setAgeOk(event.target.checked)} />
          <span>I'm 18 or have a parent or guardian's permission.</span>
        </label>
        <p>
          <a href="/privacy">Privacy</a>
        </p>
        <div className="modal-actions">
          <button className="pill ghost" type="button" onClick={() => setConsentOpen(false)}>
            Cancel
          </button>
          <button
            className="pill"
            type="button"
            disabled={!ageOk || busy}
            onClick={() => {
              setBusy(true);
              void apiSend(`/api/guilds/${guildId}/cargo/consent`, "POST", {})
                .then(() => {
                  setConsentOpen(false);
                  onSaved();
                })
                .finally(() => setBusy(false));
            }}
          >
            Turn on image scan
          </button>
        </div>
      </Modal>
    </div>
  );
}
