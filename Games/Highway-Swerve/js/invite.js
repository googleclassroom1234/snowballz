// Invite friends (2026-12-11; the Roblox version's round button opens Roblox's own invite window,
// Friends.luau). The browser has no friends list, so the button hands over the game's own link: the
// browser's share sheet where it has one (the Web Share API), else the link is copied.
//
// The link is this page's own address, its origin and path, with no query or hash: a local check's
// ?lbmock and any other setting in the address stay behind. Nothing here names a domain.

// The address to share. loc: a Location (or anything with origin and pathname).
export function shareLink(loc = (typeof location !== 'undefined' ? location : null)) {
  if (!loc || !loc.origin || loc.origin === 'null') return '';
  return loc.origin + (loc.pathname || '/');
}

const TEXT = 'Drive with me on Highway Swerve: weave through traffic, rob the hot cash, outrun the police.';

// Copy text without the Clipboard API (blocked in some frames): a hidden field and the copy command.
function copyOld(text) {
  if (typeof document === 'undefined') return false;
  const t = document.createElement('textarea');
  t.value = text; t.setAttribute('readonly', '');
  t.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0';
  document.body.appendChild(t);
  t.select();
  let ok = false;
  try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
  t.remove();
  return ok;
}

// Share or copy the link. Resolves with what happened: 'shared', 'cancelled' (the player shut the
// share sheet), 'copied', or 'shown' (neither worked: the caller shows the link to copy by hand).
// nav: the navigator (a stand-in in the tests).
export async function invite({ nav = (typeof navigator !== 'undefined' ? navigator : {}), link = shareLink() } = {}) {
  const data = { title: 'Highway Swerve', text: TEXT, url: link };
  if (link && typeof nav.share === 'function' && (typeof nav.canShare !== 'function' || nav.canShare(data))) {
    try { await nav.share(data); return 'shared'; }
    catch (e) { if (e && e.name === 'AbortError') return 'cancelled'; }      // (else not allowed here: copy it)
  }
  if (link && nav.clipboard && typeof nav.clipboard.writeText === 'function') {
    try { await nav.clipboard.writeText(link); return 'copied'; } catch (e) { /* blocked: the old way */ }
  }
  return link && copyOld(link) ? 'copied' : 'shown';
}

// What to tell the player after invite(): a line, or null when the share sheet said it all.
export function inviteNote(result, link = shareLink()) {
  if (result === 'copied') return 'Link copied. Send it to a friend to drive together';
  if (result === 'shown') return link ? `Copy this link to invite a friend: ${link}` : 'Sharing is not available here';
  return null;
}

export const INVITE_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="9" cy="8" r="3.6"/><path d="M2.8 19.6c.8-3.4 3.2-5.2 6.2-5.2s5.4 1.8 6.2 5.2"/><path d="M18.5 7.5v7M15 11h7"/></svg>';
