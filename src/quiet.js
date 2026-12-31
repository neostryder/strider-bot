/** True when `date` falls in quiet hours, using a fixed UTC offset. */
export function inQuietHours(date, timing) {
  const hour = (date.getUTCHours() + timing.utcOffsetHours + 24) % 24;
  const { quietStartHour: start, quietEndHour: end } = timing;
  return start > end ? hour >= start || hour < end : hour >= start && hour < end;
}
