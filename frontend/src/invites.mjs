const invitePattern = /^#join\/([a-f\d]{16}|[a-f\d]{32})\/([A-Za-z0-9_-]{16,100})$/i;

export function parseInvite(value, currentURL) {
  const address = value.trim();
  if (!address) throw new Error("Paste the invitation link from your host.");
  let link;
  try {
    if (!address.startsWith("#") && !/^https?:\/\//i.test(address)) throw Error();
    link = new URL(address, currentURL);
  } catch {
    throw new Error("Paste the full Cuepoint invitation, including the part after #join/.");
  }
  const current = new URL(currentURL);
  if (
    link.origin !== current.origin ||
    link.pathname.replace(/\/+$/, "") !== current.pathname.replace(/\/+$/, "")
  ) {
    throw new Error("This link belongs to another site. Open the original invitation in a new tab.");
  }
  const match = link.hash.match(invitePattern);
  if (!match) throw new Error("This invitation is incomplete. Ask your host to copy a fresh invite link.");
  return { id: match[1], invite: match[2], route: link.hash.slice(1) };
}
