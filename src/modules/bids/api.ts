/**
 * The bids module as other modules see it in the main process: everything here may be imported from outside
 * `src/modules/bids/`; every other file of the module is its own business. Add a name here before using it elsewhere.
 */
export { bidsService, usemeMail } from './main';
export { isUsemeMail } from './useme-mail';
