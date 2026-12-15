/**
 * The templates module as other modules see it in the main process: everything here may be imported from outside
 * `src/modules/templates/`; every other file of the module is its own business. Add a name here before using it elsewhere.
 */
export { chooseTemplate, pickVariant, renderTemplate } from './render';
export { TemplatesService } from './service';
