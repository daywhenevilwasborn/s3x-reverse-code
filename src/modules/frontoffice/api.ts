/**
 * The frontoffice module as other modules see it in the main process: everything here may be imported from outside
 * `src/modules/frontoffice/`; every other file of the module is its own business. Add a name here before using it elsewhere.
 */
export { FO_NICHES } from './logic';
export { FrontOfficeService } from './service';
