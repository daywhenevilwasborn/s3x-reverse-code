/**
 * The projects module as other modules see it in the main process: everything here may be imported from outside
 * `src/modules/projects/`; every other file of the module is its own business. Add a name here before using it elsewhere.
 */
export { projectsService } from './main';
