import {
  companyDetailSchema,
  currencyInputUnit,
  describeWageChange,
  formatMoney,
  formatOwnership,
  ownershipPercent,
  type CompanyDetail,
} from "@corpbot/shared";
import * as AlertDialog from "@radix-ui/react-alert-dialog";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { ArrowRight, Bell, Briefcase, ChevronDown, LogOut, Pencil, Upload, Wallet } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Link, useParams } from "react-router";
import { MemberIdentity, memberIdentityFrom } from "../components/MemberIdentity";
import { MemberPicker, useMemberPicker } from "../components/MemberPicker";
import { UnitInput } from "../components/UnitInput";
import { MemberMenu, Modal, OfferMenu, StateMessage } from "../components/ui";
import { apiSend, useGet } from "../lib/api";
import { isCompanyId, isGuildId } from "../lib/app-route";
import { formatEfficiencyStat, memberRoleLabel, shareCountLabel } from "../lib/company-format";
import { companyLoadFailure } from "../lib/company-load";
import { formatTimeRemaining } from "../lib/offers";
import { logoBase64FromDataUrl, profileHasChanges, profileIntroChanged } from "../lib/profile-form";
import { GovernanceTab, ShareOffersPanel, type GovernanceResponse, type ShareOffer } from "./governance";
import { usePageFault, useShell } from "./shell";

type TabId = "members" | "shareholders" | "governance";
type ManageView = "profile" | "offers" | "payroll" | "resign" | null;

export function CompanyPage() {
  const { guildId = "", companyId = "" } = useParams();
  const { me } = useShell();
  const now = useNow();
  const idsReady = isGuildId(guildId) && isCompanyId(companyId);
  const state = useGet<CompanyDetail>(idsReady ? `/api/guilds/${guildId}/corporations/${companyId}` : null, 15_000);
  const parsedCompany = state.data ? companyDetailSchema.safeParse(state.data) : null;
  const failure = state.error || !parsedCompany?.success ? companyLoadFailure(state.status) : null;
  const companyFailed = Boolean(idsReady && !state.loading && failure && !failure.missing);
  usePageFault(companyFailed, state.reload);
  if (!idsReady) return null;
  if (state.loading && !state.data) return <div className="skeleton" />;
  if (failure?.missing) {
    return (
      <StateMessage title={failure.title}>
        <Link to={`/app/${guildId}/corporations`}>Back to the registry</Link>
      </StateMessage>
    );
  }
  if (failure || !parsedCompany?.success) return null;
  return <CompanyView guildId={guildId} company={parsedCompany.data} viewer={me.user} now={now} onReload={state.reload} />;
}

export function CompanyView({
  guildId,
  company,
  viewer,
  now,
  onReload,
  previewGovernance,
  previewOffers,
}: {
  guildId: string;
  company: CompanyDetail;
  viewer: { id: string; avatar: string | null };
  now: number;
  onReload: () => void;
  previewGovernance?: GovernanceResponse;
  previewOffers?: ShareOffer[];
}) {
  const [tab, setTab] = useState<TabId>("members");
  const [manage, setManage] = useState<ManageView>(null);
  const governanceOpen = Boolean(company.capabilities && company.capabilities.governance.state !== "dark");
  const governance = useGet<GovernanceResponse>(
    governanceOpen && !previewGovernance ? `/api/guilds/${guildId}/corporations/${company.id}/governance` : null,
    15_000,
  );
  const offers = useGet<{ offers: ShareOffer[] }>(
    governanceOpen && !previewOffers ? `/api/guilds/${guildId}/corporations/${company.id}/share-offers` : null,
    15_000,
  );
  const governanceView = previewGovernance ?? governance.data ?? null;
  const offerRows = previewOffers ?? offers.data?.offers ?? [];
  const slogan = company.intro.trim();
  const status = company.listingStatus === "public" ? "Publicly listed" : "Privately held";
  const memberTotal = company.members.length > 0 ? company.members.length : company.memberCount;
  const pendingOffers = company.isCeo ? company.pendingOffers.filter((offer) => Date.parse(offer.expiresAt) > now) : [];
  const successionActive = Boolean(company.succession?.inProgress || governanceView?.inProgress);
  const viewerShares = company.holdings.find((holding) => holding.holderType === "user" && holding.holderId === viewer.id)?.shares ?? 0;
  const canMutate = Boolean((governanceView?.canMutate ?? false) && company.capabilities?.governance.canMutate);
  const money = (amount: number) => formatMoney(amount, company.moneyUnit, company.currencySymbol);

  function reloadAll() {
    onReload();
    governance.reload();
    offers.reload();
  }

  return (
    <section className="corp-page">
      <header className="corp-header">
        <div className="corp-identity">
          <Logo guildId={guildId} companyId={company.id} name={company.name} version={company.logoVersion} large />
          <div className="corp-identity-text">
            <div className="corp-name-row">
              <h1>{company.name}</h1>
              <span className="corp-status">{status}</span>
            </div>
            {slogan ? <p className="corp-slogan">{slogan}</p> : null}
          </div>
        </div>
        <div className="corp-header-actions">
          {company.threadUrl ? (
            <a className="pill ghost corp-discord" href={company.threadUrl} target="_blank" rel="noopener noreferrer">
              View on Discord
            </a>
          ) : null}
          {company.isCeo ? <ManageMenu onChoose={setManage} /> : null}
        </div>
      </header>
      <dl className="corp-summary">
        <div className="corp-stat">
          <dt>Treasury</dt>
          <dd>{money(company.treasury)}</dd>
        </div>
        <div className="corp-stat">
          <dt>Shares outstanding</dt>
          <dd>{shareCountLabel(company.issuedShares)}</dd>
        </div>
        <div className="corp-stat">
          <dt>Efficiency</dt>
          <dd>{formatEfficiencyStat(company.corporateEfficiency)}</dd>
        </div>
        <div className="corp-stat">
          <dt>CEO</dt>
          <dd>
            {company.ceoUserId ? (
              <MemberIdentity
                guildId={guildId}
                person={memberIdentityFrom({
                  userId: company.ceoUserId,
                  name: company.ceoName,
                  username: company.ceoUsername,
                  avatar: company.ceoAvatar ?? (company.ceoUserId === viewer.id ? viewer.avatar : null),
                  guildAvatar: company.ceoGuildAvatar,
                })}
              />
            ) : (
              "Vacant"
            )}
          </dd>
        </div>
      </dl>
      <div className="corp-tabs" role="tablist" aria-label="Corporation">
        <TabButton id="members" current={tab} count={memberTotal} onSelect={setTab}>
          Members
        </TabButton>
        <TabButton id="shareholders" current={tab} count={company.holdings.length} onSelect={setTab}>
          Shareholders
        </TabButton>
        <TabButton id="governance" current={tab} activeMark={successionActive} onSelect={setTab}>
          Governance
        </TabButton>
      </div>
      <div role="tabpanel" hidden={tab !== "members"} id="corp-panel-members">
        {company.members.length > 0 ? (
          <ul className="member-list">
            {company.members.map((member) => (
              <li className="member-row" key={member.userId}>
                <div className="member-main">
                  <MemberIdentity
                    guildId={guildId}
                    person={memberIdentityFrom({
                      userId: member.userId,
                      name: member.name,
                      username: member.username,
                      avatar: member.avatar ?? (member.userId === viewer.id ? viewer.avatar : null),
                      guildAvatar: member.guildAvatar,
                    })}
                  />
                  <div className="member-copy">
                    <div className="member-sub">
                      <span>{memberRoleLabel({ userId: member.userId, ceoUserId: company.ceoUserId, founderUserId: company.founderUserId })}</span>
                    </div>
                  </div>
                </div>
                <MemberMenu
                  userId={member.userId}
                  name={member.name}
                  onFire={
                    company.isCeo && member.userId !== company.ceoUserId
                      ? () =>
                          apiSend(`/api/guilds/${guildId}/corporations/${company.id}/members/${member.userId}/fire`, "POST", {}).then(() => {
                            reloadAll();
                          })
                      : undefined
                  }
                  onLeave={
                    !company.isCeo && member.userId === viewer.id
                      ? () =>
                          apiSend(`/api/guilds/${guildId}/corporations/${company.id}/members/${member.userId}/leave`, "POST", {}).then(() => {
                            reloadAll();
                          })
                      : undefined
                  }
                />
              </li>
            ))}
          </ul>
        ) : (
          <p className="muted corp-tab-empty">No members.</p>
        )}
      </div>
      <div role="tabpanel" hidden={tab !== "shareholders"} id="corp-panel-shareholders">
        {company.holdings.length > 0 ? (
          <ul className="member-list">
            {company.holdings.map((holding) => {
              const percent = ownershipPercent(holding.shares, company.issuedShares);
              return (
                <li className="member-row" key={`${holding.holderType}:${holding.holderId}`}>
                  <div className="member-main">
                    {holding.holderType === "user" ? (
                      <MemberIdentity
                        guildId={guildId}
                        person={memberIdentityFrom({
                          userId: holding.holderId,
                          name: holding.holderName,
                          username: holding.username,
                          avatar: holding.avatar ?? (holding.holderId === viewer.id ? viewer.avatar : null),
                          guildAvatar: holding.guildAvatar,
                        })}
                      />
                    ) : (
                      <span className="corp-logo" aria-hidden="true">
                        {holding.holderName.trim().slice(0, 1).toUpperCase() || "C"}
                      </span>
                    )}
                    <div className="member-copy">
                      {holding.holderType === "company" ? <strong className="member-name">{holding.holderName}</strong> : null}
                      <div className="member-sub">
                        <span>{holding.holderType === "company" ? "Corporation" : "Shareholder"}</span>
                      </div>
                    </div>
                  </div>
                  <span className="member-shares">
                    {shareCountLabel(holding.shares)}
                    {percent !== null ? ` · ${formatOwnership(percent)}` : ""}
                  </span>
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="muted corp-tab-empty">No shareholders.</p>
        )}
        {governanceOpen ? (
          <ShareOffersPanel
            guildId={guildId}
            companyId={company.id}
            canOffer={canMutate && viewerShares > 0}
            canMutate={canMutate}
            offers={offerRows}
            money={money}
            currencySymbol={company.currencySymbol}
            onReload={reloadAll}
          />
        ) : null}
      </div>
      <div role="tabpanel" hidden={tab !== "governance"} id="corp-panel-governance">
        {governanceOpen ? (
          <GovernanceTab
            guildId={guildId}
            companyId={company.id}
            paused={!company.capabilities?.governance.canMutate}
            view={governanceView}
            loading={previewGovernance ? false : governance.loading}
            error={previewGovernance ? undefined : governance.error}
            onReload={reloadAll}
          />
        ) : (
          <p className="muted corp-tab-empty">Governance is not available for this corporation.</p>
        )}
      </div>
      {company.isCeo ? (
        <>
          <ProfileModal
            open={manage === "profile"}
            guildId={guildId}
            company={company}
            onClose={() => setManage(null)}
            onSaved={() => {
              setManage(null);
              reloadAll();
            }}
          />
          <JobOffersModal
            open={manage === "offers"}
            guildId={guildId}
            company={company}
            offers={pendingOffers}
            now={now}
            money={money}
            onClose={() => setManage(null)}
            onChanged={reloadAll}
          />
          <PayrollModal
            open={manage === "payroll"}
            guildId={guildId}
            company={company}
            viewer={viewer}
            money={money}
            onClose={() => setManage(null)}
            onSaved={reloadAll}
          />
          <ResignDialog
            open={manage === "resign"}
            guildId={guildId}
            companyId={company.id}
            leadershipVersion={governanceView?.restricted?.leadershipVersion}
            canResign={governanceOpen && canMutate}
            onClose={() => setManage(null)}
            onResigned={() => {
              setManage(null);
              reloadAll();
            }}
          />
        </>
      ) : null}
    </section>
  );
}

function TabButton({
  id,
  current,
  count,
  activeMark,
  onSelect,
  children,
}: {
  id: TabId;
  current: TabId;
  count?: number;
  activeMark?: boolean;
  onSelect: (tab: TabId) => void;
  children: string;
}) {
  const selected = current === id;
  return (
    <button
      type="button"
      role="tab"
      id={`corp-tab-${id}`}
      aria-selected={selected}
      aria-controls={`corp-panel-${id}`}
      className={selected ? "corp-tab active" : "corp-tab"}
      onClick={() => onSelect(id)}
    >
      {children}
      {count !== undefined ? <span className="corp-tab-count">{count.toLocaleString("en-US")}</span> : null}
      {activeMark ? <span className="corp-tab-dot" aria-label="Succession in progress" /> : null}
    </button>
  );
}

function ManageMenu({ onChoose }: { onChoose: (view: ManageView) => void }) {
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger className="pill corp-manage">
        Manage
        <ChevronDown size={16} aria-hidden="true" />
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content className="menu corp-manage-menu" align="end" sideOffset={8} collisionPadding={12}>
          <DropdownMenu.Item onSelect={() => onChoose("profile")}>
            <Pencil size={16} aria-hidden="true" />
            Edit profile
          </DropdownMenu.Item>
          <DropdownMenu.Item onSelect={() => onChoose("offers")}>
            <Briefcase size={16} aria-hidden="true" />
            Job offers
          </DropdownMenu.Item>
          <DropdownMenu.Item onSelect={() => onChoose("payroll")}>
            <Wallet size={16} aria-hidden="true" />
            Payroll
          </DropdownMenu.Item>
          <DropdownMenu.Separator className="menu-separator" />
          <DropdownMenu.Item className="menu-danger" onSelect={() => onChoose("resign")}>
            <LogOut size={16} aria-hidden="true" />
            Resign as CEO
          </DropdownMenu.Item>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

function ProfileModal({
  open,
  guildId,
  company,
  onClose,
  onSaved,
}: {
  open: boolean;
  guildId: string;
  company: CompanyDetail;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [intro, setIntro] = useState(company.intro);
  const [logoPreview, setLogoPreview] = useState<string | null>(null);
  const [removeLogo, setRemoveLogo] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const logo = logoPreview ? logoBase64FromDataUrl(logoPreview) : null;
  const dirty = profileHasChanges({ intro, savedIntro: company.intro, logo, removeLogo });
  const showingLogo = Boolean(logoPreview) || (!removeLogo && Boolean(company.logoVersion));
  const wasOpen = useRef(false);

  useEffect(() => {
    if (open && !wasOpen.current) {
      setIntro(company.intro);
      setLogoPreview(null);
      setRemoveLogo(false);
      setSaving(false);
      setError(null);
    }
    wasOpen.current = open;
  }, [company.intro, company.logoVersion, open]);

  function close() {
    if (saving) return;
    onClose();
  }

  return (
    <Modal
      open={open}
      title="Edit company profile"
      onClose={close}
      closeDisabled={saving}
      backdropDismissDisabled={dirty}
      className="profile-modal"
    >
      <form
        className="modal-form profile-form"
        onSubmit={(event) => {
          event.preventDefault();
          if (saving || !dirty) return;
          const nextIntro = intro.trim();
          const introChanged = profileIntroChanged(intro, company.intro);
          if (!introChanged && !logo && !removeLogo) {
            setError("Change the introduction or the logo.");
            return;
          }
          setSaving(true);
          setError(null);
          void apiSend(`/api/guilds/${guildId}/corporations/${company.id}/profile`, "PATCH", {
            ...(introChanged ? { intro: nextIntro } : {}),
            ...(logo ? { logo } : {}),
            ...(removeLogo ? { removeLogo: true } : {}),
          })
            .then(onSaved)
            .catch((caught: unknown) => setError(caught instanceof Error ? caught.message : "Not saved."))
            .finally(() => setSaving(false));
        }}
      >
        <div className="profile-identity">
          <Logo
            guildId={guildId}
            companyId={company.id}
            name={company.name}
            version={removeLogo ? null : company.logoVersion}
            src={logoPreview}
            profile
          />
          <div className="profile-identity-copy">
            <p className="profile-company-name">{company.name}</p>
            <div className="profile-logo-actions">
              <label className={saving ? "profile-logo-change is-disabled" : "profile-logo-change"}>
                <Upload size={15} aria-hidden="true" />
                {showingLogo ? "Change logo" : "Upload logo"}
                <input
                  className="sr-only"
                  type="file"
                  accept="image/png,image/jpeg,image/webp,image/gif,image/tiff,image/heic"
                  disabled={saving}
                  onChange={(event) => {
                    const file = event.target.files?.[0];
                    event.target.value = "";
                    if (!file || saving) return;
                    if (file.size > 25 * 1024 * 1024) {
                      setError("Keep the logo under 25 MB.");
                      return;
                    }
                    void fileToDataUrl(file)
                      .then((value) => {
                        setLogoPreview(value);
                        setRemoveLogo(false);
                        setError(null);
                      })
                      .catch(() => setError("That logo could not be read."));
                  }}
                />
              </label>
              {showingLogo ? (
                <button
                  type="button"
                  className="profile-logo-remove"
                  disabled={saving}
                  onClick={() => {
                    setLogoPreview(null);
                    setRemoveLogo(Boolean(company.logoVersion));
                    setError(null);
                  }}
                >
                  Remove
                </button>
              ) : null}
            </div>
          </div>
        </div>
        <label className="profile-intro-field">
          <span>Introduction</span>
          <textarea
            id="profile-intro"
            value={intro}
            maxLength={300}
            rows={4}
            disabled={saving}
            onChange={(event) => setIntro(event.target.value)}
          />
        </label>
        {error ? <p className="loss">{error}</p> : null}
        <div className="profile-footer">
          <button className="profile-cancel" type="button" onClick={close} disabled={saving}>
            Cancel
          </button>
          <button className="pill" type="submit" disabled={saving || !dirty}>
            {saving ? "Saving" : "Save changes"}
          </button>
        </div>
      </form>
    </Modal>
  );
}

function JobOffersModal({
  open,
  guildId,
  company,
  offers,
  now,
  money,
  onClose,
  onChanged,
}: {
  open: boolean;
  guildId: string;
  company: CompanyDetail;
  offers: CompanyDetail["pendingOffers"];
  now: number;
  money: (amount: number) => string;
  onClose: () => void;
  onChanged: () => void;
}) {
  const picker = useMemberPicker(
    open ? `/api/guilds/${guildId}/corporations/${company.id}/people-search` : null,
  );
  const [wage, setWage] = useState("0");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  return (
    <Modal open={open} title="Job offers" onClose={onClose} wide>
      <form
        className="modal-form"
        onSubmit={(event) => {
          event.preventDefault();
          if (!picker.selected) {
            setError("Choose a person in this server.");
            return;
          }
          if (!/^\d+$/.test(wage.trim())) {
            setError("Enter a whole daily wage.");
            return;
          }
          setSaving(true);
          setError(null);
          void apiSend(`/api/guilds/${guildId}/corporations/${company.id}/offers`, "POST", {
            recipientUserId: picker.selected.userId,
            wage: Number(wage.trim()),
            requestId: crypto.randomUUID(),
          })
            .then(() => {
              picker.reset();
              setWage("0");
              onChanged();
            })
            .catch((caught: unknown) => setError(caught instanceof Error ? caught.message : "Not sent."))
            .finally(() => setSaving(false));
        }}
      >
        <MemberPicker
          guildId={guildId}
          label="Recipient"
          labelId="job-offer-recipient-label"
          query={picker.query}
          selected={picker.selected}
          hits={picker.hits}
          status={picker.status}
          error={picker.error}
          notice={picker.notice}
          resultsLabel="Recipient search results"
          onQueryChange={(value) => void picker.search(value)}
          onChoose={picker.choose}
          onClear={picker.clear}
        />
        <label className="field">
          <span>Daily wage</span>
          <UnitInput
            unit={currencyInputUnit(company.moneyUnit, company.currencySymbol)}
            value={wage}
            onChange={(event) => setWage(event.target.value)}
            inputMode="numeric"
          />
        </label>
        {error ? <p className="loss">{error}</p> : null}
        <div className="modal-actions">
          <button className="pill" type="submit" disabled={saving}>
            {saving ? "Sending" : "Send offer"}
          </button>
        </div>
      </form>
      {offers.length > 0 ? (
        <ul className="member-list">
          {offers.map((offer) => (
            <li className="member-row" key={offer.id}>
              <div className="member-main">
                <MemberIdentity
                  guildId={guildId}
                  person={memberIdentityFrom({
                    userId: offer.recipientUserId,
                    name: offer.name,
                    username: offer.username,
                    avatar: offer.avatar,
                    guildAvatar: offer.guildAvatar,
                  })}
                />
                <div className="member-copy">
                  <div className="member-sub">
                    <span>
                      {money(offer.wage)} · {formatTimeRemaining(offer.expiresAt, now)}
                    </span>
                  </div>
                </div>
              </div>
              <OfferMenu
                userId={offer.recipientUserId}
                name={offer.name}
                onRescind={() =>
                  apiSend(`/api/guilds/${guildId}/corporations/${company.id}/offers/${offer.id}/rescind`, "POST", {}).then(() => {
                    onChanged();
                  })
                }
              />
            </li>
          ))}
        </ul>
      ) : (
        <p className="muted">No outstanding offers.</p>
      )}
    </Modal>
  );
}

type WageConfirm = {
  userId: string;
  name: string;
  avatar: string | null;
  username: string | null;
  guildAvatar: string | null;
  role: string;
  previous: number;
  next: number;
  draft: string;
  notify: boolean;
};

function PayrollModal({
  open,
  guildId,
  company,
  viewer,
  money,
  onClose,
  onSaved,
}: {
  open: boolean;
  guildId: string;
  company: CompanyDetail;
  viewer: { id: string; avatar: string | null };
  money: (amount: number) => string;
  onClose: () => void;
  onSaved: () => void;
}) {
  const payroll = company.members.reduce((sum, member) => sum + (member.wage ?? 0), 0);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<WageConfirm | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (open) return;
    setEditingId(null);
    setDraft("");
    setError(null);
    setConfirm(null);
    setSaving(false);
  }, [open]);

  function close() {
    if (saving) return;
    onClose();
  }

  function startEdit(member: CompanyDetail["members"][number]) {
    if (member.wage === null) return;
    setEditingId(member.userId);
    setDraft(String(member.wage));
    setError(null);
    setConfirm(null);
  }

  function cancelEdit() {
    setEditingId(null);
    setDraft("");
    setError(null);
  }

  function requestConfirm(member: CompanyDetail["members"][number]) {
    if (member.wage === null) return;
    const trimmed = draft.trim();
    if (!/^\d+$/.test(trimmed)) {
      setError("Enter a whole amount.");
      return;
    }
    const next = Number(trimmed);
    if (!Number.isSafeInteger(next)) {
      setError("Enter a whole amount.");
      return;
    }
    if (next === member.wage) return;
    setError(null);
    setConfirm({
      userId: member.userId,
      name: member.name,
      avatar: member.avatar ?? (member.userId === viewer.id ? viewer.avatar : null),
      username: member.username ?? null,
      guildAvatar: member.guildAvatar ?? null,
      role: memberRoleLabel({ userId: member.userId, ceoUserId: company.ceoUserId, founderUserId: company.founderUserId }),
      previous: member.wage,
      next,
      draft: trimmed,
      notify: member.userId !== company.ceoUserId,
    });
  }

  function confirmChange() {
    if (!confirm) return;
    setSaving(true);
    setError(null);
    void apiSend(`/api/guilds/${guildId}/corporations/${company.id}/members/${confirm.userId}/wage`, "PATCH", { wage: confirm.next })
      .then(() => {
        setConfirm(null);
        setEditingId(null);
        setDraft("");
        onSaved();
      })
      .catch((caught: unknown) => setError(caught instanceof Error ? caught.message : "Not saved."))
      .finally(() => setSaving(false));
  }

  const change = confirm ? describeWageChange(confirm.previous, confirm.next, money) : null;

  return (
    <Modal
      open={open}
      title={confirm ? "Confirm wage change" : "Payroll"}
      onClose={close}
      backdropDismissDisabled={Boolean(editingId || confirm)}
      onBack={
        confirm
          ? () => {
              if (saving) return;
              setEditingId(confirm.userId);
              setDraft(confirm.draft);
              setConfirm(null);
              setError(null);
            }
          : undefined
      }
      closeDisabled={saving}
      wide={!confirm}
    >
      {confirm ? (
        <div className="wage-confirm">
          <div className="member-main">
            <MemberIdentity
              guildId={guildId}
              person={memberIdentityFrom({
                userId: confirm.userId,
                name: confirm.name,
                username: confirm.username,
                avatar: confirm.avatar,
                guildAvatar: confirm.guildAvatar,
              })}
            />
            <div className="member-copy">
              <div className="member-sub">
                <span>{confirm.role}</span>
              </div>
            </div>
          </div>
          <div className="wage-confirm-compare">
            <div>
              <p className="wage-confirm-label">Current daily wage</p>
              <p className="wage-confirm-amount">{money(confirm.previous)}</p>
            </div>
            <ArrowRight className="wage-confirm-arrow" size={18} aria-hidden="true" />
            <div>
              <p className="wage-confirm-label">New daily wage</p>
              <p className="wage-confirm-amount">
                {money(confirm.next)}
                {change ? <span className={change.tone}>{change.label}</span> : null}
              </p>
            </div>
          </div>
          {confirm.notify ? (
            <p className="wage-confirm-note">
              <Bell size={16} aria-hidden="true" />
              <span>{confirm.name} will be notified of this wage change.</span>
            </p>
          ) : null}
          {error ? <p className="loss">{error}</p> : null}
          <div className="modal-actions wage-confirm-actions">
            <button
              className="pill ghost"
              type="button"
              disabled={saving}
              onClick={() => {
                setEditingId(confirm.userId);
                setDraft(confirm.draft);
                setConfirm(null);
                setError(null);
              }}
            >
              Back
            </button>
            <button className="pill" type="button" disabled={saving} onClick={confirmChange} autoFocus>
              {saving ? "Saving" : "Confirm change"}
            </button>
          </div>
        </div>
      ) : (
        <>
          <dl className="gov-stats">
            <div>
              <dt>Treasury</dt>
              <dd>{money(company.treasury)}</dd>
            </div>
            <div>
              <dt>Daily wages</dt>
              <dd>{money(payroll)}</dd>
            </div>
          </dl>
          <p className="muted">Wages are paid from the treasury at 00:00 UTC. If the treasury is short, the cash on hand is split in proportion to wages.</p>
          <ul className="member-list">
            {company.members.map((member) =>
              member.wage === null ? null : (
                <li className="member-row" key={member.userId}>
                  <div className="member-main">
                    <MemberIdentity
                      guildId={guildId}
                      person={memberIdentityFrom({
                        userId: member.userId,
                        name: member.name,
                        username: member.username,
                        avatar: member.avatar ?? (member.userId === viewer.id ? viewer.avatar : null),
                        guildAvatar: member.guildAvatar,
                      })}
                    />
                    <div className="member-copy">
                      <div className="member-sub">
                        <span>{memberRoleLabel({ userId: member.userId, ceoUserId: company.ceoUserId, founderUserId: company.founderUserId })}</span>
                      </div>
                    </div>
                  </div>
                  <MemberWage
                    userId={member.userId}
                    name={member.name}
                    wage={member.wage}
                    moneyUnit={company.moneyUnit}
                    currencySymbol={company.currencySymbol}
                    editing={editingId === member.userId}
                    draft={editingId === member.userId ? draft : String(member.wage)}
                    error={editingId === member.userId ? error : null}
                    onEdit={() => startEdit(member)}
                    onDraft={setDraft}
                    onCancel={cancelEdit}
                    onSave={() => requestConfirm(member)}
                  />
                </li>
              ),
            )}
          </ul>
        </>
      )}
    </Modal>
  );
}

function ResignDialog({
  open,
  guildId,
  companyId,
  leadershipVersion,
  canResign,
  onClose,
  onResigned,
}: {
  open: boolean;
  guildId: string;
  companyId: string;
  leadershipVersion: number | undefined;
  canResign: boolean;
  onClose: () => void;
  onResigned: () => void;
}) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <AlertDialog.Root
      open={open}
      onOpenChange={(next) => {
        if (pending) return;
        if (!next) {
          setError(null);
          onClose();
        }
      }}
    >
      <AlertDialog.Portal>
        <AlertDialog.Overlay className="modal-overlay" />
        <AlertDialog.Content className="modal">
          <AlertDialog.Title>Resign as CEO?</AlertDialog.Title>
          <AlertDialog.Description>
            This removes executive authority immediately and sets your wage to zero. Shareholders keep their shares. A succession process starts if
            the office is left vacant.
          </AlertDialog.Description>
          {!canResign || leadershipVersion === undefined ? (
            <p className="loss">Resignation is unavailable until governance can be updated.</p>
          ) : null}
          {error ? <p className="loss">{error}</p> : null}
          <div className="modal-actions">
            <button
              className="pill decline"
              type="button"
              disabled={pending || !canResign || leadershipVersion === undefined}
              onClick={() => {
                if (leadershipVersion === undefined) return;
                setPending(true);
                setError(null);
                void apiSend(`/api/guilds/${guildId}/corporations/${companyId}/resign`, "POST", {
                  requestId: crypto.randomUUID(),
                  leadershipVersion,
                })
                  .then(onResigned)
                  .catch((caught: unknown) => setError(caught instanceof Error ? caught.message : "Not resigned."))
                  .finally(() => setPending(false));
              }}
            >
              {pending ? "Resigning" : "Resign as CEO"}
            </button>
            <AlertDialog.Cancel className="pill ghost" disabled={pending}>
              Cancel
            </AlertDialog.Cancel>
          </div>
        </AlertDialog.Content>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  );
}

function MemberWage({
  userId,
  name,
  wage,
  moneyUnit,
  currencySymbol,
  editing,
  draft,
  error,
  onEdit,
  onDraft,
  onCancel,
  onSave,
}: {
  userId: string;
  name: string;
  wage: number;
  moneyUnit: CompanyDetail["moneyUnit"];
  currencySymbol: string;
  editing: boolean;
  draft: string;
  error: string | null;
  onEdit: () => void;
  onDraft: (value: string) => void;
  onCancel: () => void;
  onSave: () => void;
}) {
  const amount = formatMoney(wage, moneyUnit, currencySymbol);
  const trimmed = draft.trim();
  const parsed = /^\d+$/.test(trimmed) ? Number(trimmed) : null;
  const unchanged = parsed !== null && Number.isSafeInteger(parsed) && parsed === wage;
  if (!editing) {
    return (
      <div className="member-wage">
        <span className="member-shares">{amount}</span>
        <button type="button" className="icon-button" aria-label={`Edit wage for ${name}`} onClick={onEdit}>
          <Pencil size={14} aria-hidden="true" />
        </button>
      </div>
    );
  }
  return (
    <form
      className="member-wage-edit"
      onSubmit={(event) => {
        event.preventDefault();
        if (unchanged) return;
        onSave();
      }}
    >
      <label className="sr-only" htmlFor={`wage-${userId}`}>
        Wage for {name}
      </label>
      <UnitInput
        id={`wage-${userId}`}
        aria-label={`Wage for ${name}`}
        unit={currencyInputUnit(moneyUnit, currencySymbol)}
        inputMode="numeric"
        value={draft}
        autoFocus
        onChange={(event) => onDraft(event.target.value)}
      />
      <button className="pill" type="submit" disabled={unchanged}>
        Save
      </button>
      <button className="pill ghost" type="button" onClick={onCancel}>
        Cancel
      </button>
      {error ? <span className="loss">{error}</span> : null}
    </form>
  );
}

function Logo({
  guildId,
  companyId,
  name,
  version,
  src,
  large = false,
  profile = false,
}: {
  guildId: string;
  companyId: string;
  name: string;
  version: string | null;
  src?: string | null;
  large?: boolean;
  profile?: boolean;
}) {
  const className = ["corp-logo", large ? "large" : "", profile ? "profile" : ""].filter(Boolean).join(" ");
  const image = src || (version ? `/api/guilds/${guildId}/corporations/${companyId}/logo?v=${version}` : null);
  if (!image) {
    return (
      <span className={className} aria-hidden="true">
        {initials(name)}
      </span>
    );
  }
  return <img className={className} src={image} alt="" />;
}

function initials(name: string): string {
  const parts = name.trim().split(/\s+/).slice(0, 2);
  const letters = parts.map((part) => part[0] ?? "").join("");
  return letters.toUpperCase() || "C";
}

function useNow(intervalMs = 30_000) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), intervalMs);
    return () => window.clearInterval(timer);
  }, [intervalMs]);
  return now;
}

function fileToDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === "string" ? reader.result : "";
      if (!result) reject(new Error("unreadable"));
      else resolve(result);
    };
    reader.onerror = () => reject(reader.error ?? new Error("unreadable"));
    reader.readAsDataURL(file);
  });
}
