/** Wire-level constants shared with the sandboxed preload (must not import zod or other libraries). */

/** Channel names are `namespace.method`: lowercase namespace, camelCase method. */
export const CHANNEL_PATTERN = /^[a-z][a-z0-9]*\.[a-zA-Z][a-zA-Z0-9]*$/;

export const DESK_EVENT_CHANNEL = 'desk:event';
export const DESK_INVOKE_CHANNEL = 'desk:invoke';
