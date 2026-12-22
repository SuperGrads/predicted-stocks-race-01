// Time as the exchange sees it. The bot never trusts the computer's time zone, and it corrects the computer's
// clock by the venue's, so a machine that runs a minute late still trades on time.

const PARTS = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/New_York',
  hourCycle: 'h23',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
});

/** New York calendar day and minutes since midnight there. */
export function newYork(ms) {
  const part = Object.fromEntries(PARTS.formatToParts(new Date(ms)).map((p) => [p.type, p.value]));
  return {
    day: `${part.year}-${part.month}-${part.day}`,
    minute: Number(part.hour) * 60 + Number(part.minute) + Number(part.second) / 60,
    text: `${part.hour}:${part.minute}:${part.second}`,
  };
}

/** '10:30' as minutes since midnight. */
export function minuteOf(text) {
  const [hours, minutes] = text.split(':').map(Number);
  return hours * 60 + minutes;
}

/** The real clock, shifted by how far the venue's clock is ahead of this computer's. */
export function systemClock(offsetMs = 0) {
  return {
    now: () => Date.now() + offsetMs,
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, Math.max(0, ms))),
  };
}
