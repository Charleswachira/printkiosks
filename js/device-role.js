/* Robust device-role detection shared by dashboard and pairing pages.
 * Mobile OS fingerprints win over viewport size; Windows touch laptops stay laptops.
 * A saved role is treated as an explicit user override, never as an automatic guess.
 */
export function detectPrintKioskDeviceRole() {
  try {
    const forced = localStorage.getItem('printkiosk-device-role');
    if (forced === 'phone' || forced === 'laptop') return { role: forced, source: 'manual', confidence: 'explicit' };
  } catch (_) { /* Continue with platform detection. */ }

  const ua = String(navigator.userAgent || '');
  const platform = String(navigator.userAgentData?.platform || navigator.platform || '');
  const combined = `${platform} ${ua}`.toLowerCase();
  const mobileHint = navigator.userAgentData?.mobile === true;
  const touchPoints = Number(navigator.maxTouchPoints || 0);
  const coarsePointer = Boolean(window.matchMedia?.('(pointer: coarse)').matches);

  // Android and iOS can present desktop-like browser user agents; identify by OS first.
  if (/android|iphone|ipad|ipod|windows phone|kaios/.test(combined)) {
    return { role: 'phone', source: 'mobile-operating-system', confidence: 'high' };
  }
  // iPadOS desktop mode intentionally reports a Macintosh platform.
  if (/macintosh|macintel/.test(combined) && touchPoints > 1) {
    return { role: 'phone', source: 'ipad-desktop-mode', confidence: 'high' };
  }
  // Preserve touch-enabled Windows convertibles as shop laptops.
  if (/windows|win32|win64|macintosh|macintel|linux x86_64|x11|cros|chrome os/.test(combined)) {
    return { role: 'laptop', source: 'desktop-operating-system', confidence: 'high' };
  }
  // Fallback for unusual and privacy-reduced browsers.
  const width = Math.min(Number(window.screen?.width || Infinity), Number(window.innerWidth || Infinity));
  if (mobileHint || ((touchPoints > 0 || coarsePointer) && width <= 900)) {
    return { role: 'phone', source: 'touch-small-screen-fallback', confidence: 'medium' };
  }
  return { role: 'laptop', source: 'desktop-fallback', confidence: 'medium' };
}

export function setPrintKioskDeviceRole(role) {
  if (!['phone', 'laptop'].includes(role)) throw new Error('Unknown PrintKiosk device role.');
  localStorage.setItem('printkiosk-device-role', role);
}

export function clearPrintKioskDeviceRole() {
  localStorage.removeItem('printkiosk-device-role');
}
