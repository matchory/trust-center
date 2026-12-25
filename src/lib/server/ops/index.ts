import { ACCESS_GROUP_OPERATIONS } from './access/groups';
import { AGENT_OPERATIONS } from './agents/pending-actions';
import { AGREEMENT_OPERATIONS } from './content/agreements';
import { ANSWER_OPERATIONS } from './content/answers';
import { CERTIFICATION_OPERATIONS } from './content/certifications';
import { CONTROL_GROUP_OPERATIONS } from './content/control-groups';
import { CONTROL_OPERATIONS } from './content/controls';
import { ANSWER_CATEGORY_OPERATIONS } from './content/answer-categories';
import { DOCUMENT_CATEGORY_OPERATIONS } from './content/document-categories';
import { DOCUMENT_OPERATIONS } from './content/documents';
import { POSTURE_OPERATIONS } from './content/posture';
import { SUBPROCESSOR_OPERATIONS } from './content/subprocessors';
import { UPDATE_OPERATIONS } from './content/updates';
import { INSIGHT_OPERATIONS } from './insights';
import { listOperations, registerOperations } from './registry';

registerOperations([
	...CONTROL_OPERATIONS,
	...CONTROL_GROUP_OPERATIONS,
	...DOCUMENT_CATEGORY_OPERATIONS,
	...ANSWER_CATEGORY_OPERATIONS,
	...DOCUMENT_OPERATIONS,
	...ANSWER_OPERATIONS,
	...CERTIFICATION_OPERATIONS,
	...SUBPROCESSOR_OPERATIONS,
	...POSTURE_OPERATIONS,
	...UPDATE_OPERATIONS,
	...AGREEMENT_OPERATIONS,
	...ACCESS_GROUP_OPERATIONS,
	...AGENT_OPERATIONS,
	...INSIGHT_OPERATIONS
]);

export { getOperation, listOperations } from './registry';
export { listOperations as operations };
