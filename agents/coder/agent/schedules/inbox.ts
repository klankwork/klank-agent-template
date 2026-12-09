import { klankInbox } from '../../../../lib/schedules';
import { workAuth, workMessage } from '../../../../lib/work';
import klank from '../channels/klank';
import spec from '../lib/spec';

export default klankInbox(spec, (work, to) => to(klank, work).send(workMessage(work), { auth: workAuth(spec, work), turnPolicy: 'queue' }));
