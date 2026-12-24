/**
 * The agents module as other modules see it in the main process: everything here may be imported from outside
 * `src/modules/agents/`; every other file of the module is its own business. Add a name here before using it elsewhere.
 */
export { Archive } from './cardinal/archive';
export { areaHistory, areaStates, CARDINAL_AREAS, painArea, pickArea } from './cardinal/cardinal-map';
export { chronicle } from './cardinal/chronicle';
export { knowledgeTree } from './cardinal/knowledge-tree';
export { answerBud } from './cardinal/tree-growth';
export { selfReview } from './cardinal/self-review';
export { examDecisions, memoryGain, memoryProof, PROOF_WORDS } from './cardinal/exam-score';
export { caseFor, modelFree, NO_MODEL_LOG, otherCases } from './cardinal/lesson-cases';
export type { LessonCase } from './cardinal/lesson-cases';
export { decidedLetters, pickPrecedents, precedentsText } from './cardinal/precedents';
export { painSignals } from './cardinal/pain-steps';
export { CARDINAL_SCOUT_TITLE, jsonFrom, SCOUT_ASK, SCOUT_SLUG, scoutEvidence, scoutPage } from './cardinal/system-learning';
export { offerLine, secondChannelMessage } from './mail/autoreply';
export { letterBrief } from './mail/letter-brief';
export { pinFact } from './mail/letter-facts';
export { fixOffers, isOrderingNiche, lintDraft, momentFor, splitDrafts, voiceFor, withUsFooter } from './mail/letter-style';
export { factFlags, parseDraft, usDashes, withoutLinks } from './mail/letter-text';
export { mailboxOfWriter, regionOf, WRITER_SLUGS } from './mail/outbox-types';
export { outcomeOf } from './run/dispatch';
export { modelShifted } from './run/claude-cli';
export { checkFacts } from './run/fact-check';
export { injectionIn } from './run/injection';
export { resolveKey } from './run/keypool';
export { US_LETTER_ASK, writerNotes } from './run/recipes';
export { DEPARTMENT_INFO } from './run/roster';
export { COMMON_RULES, unsupportedLinks } from './run/runner';
export { assertPublicUrl, engineResting, politeTurn, restEngine, webSearch } from './run/web-research';
export { supersededLesson } from './service';
export type { AgentsService } from './service';
export { agentRunner, agentsService, outboxService, SCOUT_EVERY_HOURS } from './main';
