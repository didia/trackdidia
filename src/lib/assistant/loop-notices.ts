/**
 * How many routine notices this device sent on a day. They share the coach's daily notification cap,
 * and like it they are about this device only.
 */
const KEY = "trackdidia.assistant.notices";

export const loopNoticesOn = (date: string): number => {
  const [day, count] = (localStorage.getItem(KEY) ?? "").split(":");
  return day === date ? Number(count) || 0 : 0;
};

export const recordLoopNotice = (date: string): void =>
  localStorage.setItem(KEY, `${date}:${loopNoticesOn(date) + 1}`);
