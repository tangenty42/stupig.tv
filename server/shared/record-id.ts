import * as z from 'zod'

// Keep unsigned BIGINT identifiers as decimal strings through the API and clipboard.
export const record_id = z.string().regex(/^[1-9]\d{0,19}$/).refine(value => value.length < 20 || value <= '18446744073709551615')
