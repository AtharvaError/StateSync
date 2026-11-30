/** What to call this device when talking to people about it. */
export function deviceName(): string {
  const ua = navigator.userAgent
  if (/iPad|Macintosh(?=.*Mobile)/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)) return 'iPad'
  if (/iPhone/.test(ua)) return 'iPhone'
  if (/Android/.test(ua)) return /Mobile/.test(ua) ? 'Android phone' : 'Android tablet'
  if (/CrOS/.test(ua)) return 'Chromebook'
  if (/Windows/.test(ua)) return 'Windows computer'
  if (/Mac/.test(ua)) return 'Mac'
  return /Linux/.test(ua) ? 'Linux computer' : 'This device'
}
