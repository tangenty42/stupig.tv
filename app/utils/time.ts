import type { Dayjs } from 'dayjs'
import dayjs from 'dayjs'
import timezone from 'dayjs/plugin/timezone.js'
import utc from 'dayjs/plugin/utc.js'

dayjs.extend(utc)
dayjs.extend(timezone)

export interface SimpleDuration {
  year: number
  month: number
  day: number
  hour: number
  minute: number
  second: number
}
export interface SimpleDateTime {
  year: number
  month: number
  day: number
  hour: number
  minute: number
  second: number
}
export type DayjsLike = string | number | Dayjs | Date | null | undefined
export type DateLike = Exclude<DayjsLike, null | undefined>
export type Durationlike = [DateLike, DateLike] | number
export interface DurationFormatOptions {
  expand?: boolean
  just_now?: string
  timezone: string
}

const DAYS_IN_A_YEAR = 365.2425
const DAYS_IN_A_MONTH = DAYS_IN_A_YEAR / 12

const YEAR_MS = 1000 * 60 * 60 * 24 * DAYS_IN_A_YEAR
const MONTH_MS = 1000 * 60 * 60 * 24 * DAYS_IN_A_MONTH
const DAY_MS = 1000 * 60 * 60 * 24
const HOUR_MS = 1000 * 60 * 60
const MINUTE_MS = 1000 * 60
const SECOND_MS = 1000

export function localize_date(input: DateLike, keep_local: boolean | undefined, timezone: string) {
  if (typeof input === 'string' || typeof input === 'number') {
    return dayjs.utc(input).tz(timezone, keep_local ?? false)
  }
  return dayjs(input).tz(timezone, keep_local ?? false)
}

export function duration_between(start_date: DateLike, end_date: DateLike, timezone: string) {
  let start = localize_date(start_date, false, timezone)
  let end = localize_date(end_date, false, timezone)

  if (start.isAfter(end)) {
    [start, end] = [end, start]
  }

  // THIS IS A GOOD COMMENT BEGIN
  /**
   * POV: again, good material for 屎山论剑.
   * 此 BUG 还是看 yuan 的主页偶然发现的，
   * 2026 年 8 月 28 是 2026 年 9 月 28 日的 15 小时前这一块，
   * 差点栽在这 :)
   */
  // THIS IS A GOOD COMMENT END

  const year = end.diff(start, 'year')
  start = start.add(year, 'year')
  const month = end.diff(start, 'month')
  start = start.add(month, 'month')
  const day = end.diff(start, 'day')
  start = start.add(day, 'day')
  const hour = end.diff(start, 'hour')
  start = start.add(hour, 'hour')
  const minute = end.diff(start, 'minute')
  start = start.add(minute, 'minute')
  const second = end.diff(start, 'second')

  return {
    year,
    month,
    day,
    hour,
    minute,
    second,
  }
}

export function duration_read(duration: Durationlike, timezone: string) {
  if (typeof duration === 'number') {
    let remaining = Math.abs(duration)
    const year = Math.floor(remaining / YEAR_MS)
    remaining -= year * YEAR_MS
    const month = Math.floor(remaining / MONTH_MS)
    remaining -= month * MONTH_MS
    const day = Math.floor(remaining / DAY_MS)
    remaining -= day * DAY_MS
    const hour = Math.floor(remaining / HOUR_MS)
    remaining -= hour * HOUR_MS
    const minute = Math.floor(remaining / MINUTE_MS)
    remaining -= minute * MINUTE_MS
    const second = Math.floor(remaining / SECOND_MS)
    return {
      year,
      month,
      day,
      hour,
      minute,
      second,
    }
  }

  const [start, end] = duration
  return duration_between(start, end, timezone)
}

export function duration_build_string(duration: Durationlike, template: string | [string, string], options: DurationFormatOptions) {
  const {
    year,
    month,
    day,
    hour,
    minute,
    second,
  } = duration_read(duration, options.timezone)
  const just_now = options.just_now ?? ''
  const formated = duration_format(duration, { expand: false, just_now, timezone: options.timezone })
  const formated_expand = duration_format(duration, { expand: true, timezone: options.timezone })
  const replacements: Record<string, string> = {
    '{Y}': `${year}`,
    '{M}': `${month}`,
    '{D}': `${day}`,
    '{h}': `${hour}`,
    '{i}': `${minute}`,
    '{s}': `${second}`,
    '{formated}': formated,
    '{formated_expand}': formated_expand,
  }
  const regex = new RegExp(Object.keys(replacements).join('|'), 'g')

  if (Array.isArray(template)) {
    return (formated === just_now ? template[1] : template[0]).replace(regex, match => replacements[match]!)
  }
  return template.replace(regex, match => replacements[match]!)
}

export function duration_format(duration: Durationlike, options: DurationFormatOptions) {
  const {
    year,
    month,
    day,
    hour,
    minute,
    second,
  } = duration_read(duration, options.timezone)
  if (options.expand) {
    const parts = [
      year ? ` ${year} 年` : '',
      month ? ` ${month} 个月` : '',
      day ? ` ${day} 天` : '',
      hour ? ` ${hour} 小时` : '',
      minute ? ` ${minute} 分` : '',
      second ? ` ${(`${second}`).padStart(2, '0')} 秒` : '',
    ]
    return parts.filter(Boolean).toSpliced(2)
      .join('')
      .replace(/^ 0/, ' ')
      .replace(/分$/, '分钟') || ' 0 秒'
  }
  else {
    const parts = [
      year ? ` ${year} 年` : '',
      month ? ` ${month} 个月` : '',
      day ? ` ${day} 天` : '',
      hour ? ` ${hour} 小时` : '',
      minute ? ` ${minute} 分钟` : '',
    ]
    return parts.filter(Boolean)[0] || (options.just_now ?? ` ${second} 秒`)
  }
}

/** Clamp clock skew only for display. Without an expectation, keep both directions. */
export function relative_time_format(
  date: DateLike,
  { now_ms, timezone }: { now_ms: number, timezone: string },
  { expected, precise = false }: { expected?: 'past' | 'future', precise?: boolean } = {},
) {
  const time = localize_date(date, false, timezone)
  const delta = time.valueOf() - now_ms
  const future = expected ? expected === 'future' : delta > 0
  if ((future ? delta : - delta) < (precise ? SECOND_MS : MINUTE_MS))
    return future ? '马上' : '刚刚'

  const duration = duration_format([time, now_ms], { timezone, expand: precise })
  return duration.trim() + (future ? '后' : '前')
}

const milliseconds = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 0 })

/** Technical timings always read in milliseconds, grouped like other numbers on the site. */
export function milliseconds_format(ms: number) {
  return `${milliseconds.format(Math.round(ms))} 毫秒`
}

export function datetime_read(date: DateLike, timezone: string) {
  const d = localize_date(date, false, timezone)
  return {
    year: d.year(),
    month: d.month() + 1,
    day: d.date(),
    hour: d.hour(),
    minute: d.minute(),
    second: d.second(),
  }
}

export function datetime_build_string(date: DateLike, template: string, timezone: string) {
  const { year, month, day, hour, minute, second } = datetime_read(date, timezone)
  const hour_12 = hour % 12 || 12
  const replacements: Record<string, string> = {
    '{YYYY}': `${year}`,
    '{MM}': `${month}`.padStart(2, '0'),
    '{DD}': `${day}`.padStart(2, '0'),
    '{HH}': `${hour}`.padStart(2, '0'),
    '{hh}': `${hour_12}`.padStart(2, '0'),
    '{mm}': `${minute}`.padStart(2, '0'),
    '{ss}': `${second}`.padStart(2, '0'),
    '{YY}': `${(`${year}`).slice(- 2)}`,
    '{M}': `${month}`,
    '{D}': `${day}`,
    '{H}': `${hour}`,
    '{h}': `${hour_12}`,
    '{m}': `${minute}`,
    '{s}': `${second}`,
  }
  const regex = new RegExp(Object.keys(replacements).join('|'), 'g')

  return template.replace(regex, match => replacements[match]!)
}

export function date_format(date: DateLike, timezone: string) {
  return datetime_build_string(date, '{YYYY}/{M}/{D}', timezone)
}

function with_timezone(value: Dayjs, format: string) {
  const offset = value.utcOffset() === 0 ? '' : value.format('Z').replace(/^([+-])0/, '$1').replace(/:00$/, '')
  return `(UTC${offset}) ${value.format(format)}`
}

export function time_format(date: DateLike, timezone: string) {
  return with_timezone(localize_date(date, false, timezone), 'HH:mm:ss')
}

export function datetime_format(date: DateLike, timezone: string) {
  return with_timezone(localize_date(date, false, timezone), 'YYYY/M/D HH:mm:ss')
}

export function local_datetime_input(date: Date) {
  return with_timezone(dayjs(date), 'YYYY-MM-DD HH:mm')
}
