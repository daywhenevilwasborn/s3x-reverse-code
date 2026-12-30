/**
 * The leads module as other modules see it in the main process: everything here may be imported from outside
 * `src/modules/leads/`; every other file of the module is its own business. Add a name here before using it elsewhere.
 */
export { AD_CLAIM, CLAIM_SAY, claimEvidence, claimsOf, claimsSiteDown, judge, outlived, quotedSpeed, quoteOf, quotesIn, supports, unreadFacts } from './presend';
export type { Claim } from './presend';
export type { SitePhoto } from './site-photo';
export { signalsOf } from './signals';
export { activityOf, FIELD_POOR, fieldSlowness, whyNotWrite } from './signals-shared';
export type { FieldSpeed, SiteSignals } from './signals-shared';
export type { CertKind, SiteProblem, SiteReport, SiteSpeed } from './site-check';
export { SUPPLY_FLOOR, writableFirstLetters } from './supply';
export { parseDetail } from './screen';
export type { ScreenDetail } from './screen';
export { leadsService } from './main';
