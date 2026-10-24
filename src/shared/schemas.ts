import { z } from 'zod';
import { isDayKey, TIME_RE } from './dates';
import { isHttpUrl } from './text';

/**
 * Reusable zod building blocks. Messages of custom refinements are stable keys that the renderer
 * translates (`ru.validation`), so no UI language leaks into shared code.
 */
export const zId = z.number().int().positive();
export const zDayKey = z.string().refine(isDayKey, { message: 'dayKey' });
export const zTime = z.string().regex(TIME_RE, { message: 'time' });
export const zHttpUrl = z.string().trim().max(2000).refine(isHttpUrl, { message: 'httpUrl' });
/** Optional URL field in forms: empty string or a valid http(s) URL. */
export const zUrlOrEmpty = z.union([z.literal(''), zHttpUrl]);
export const zTitle = z.string().trim().min(1, { message: 'required' }).max(200);
export const zText = (max: number) => z.string().max(max);
export const zSearch = z.string().trim().max(200);
