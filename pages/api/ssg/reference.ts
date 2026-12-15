import { withAuth } from '@lib/auth/withAuth';
import { handleSsgReference } from '@lib/ssg/reference-handler';

export default withAuth(
  (req, res) => handleSsgReference(req, res),
  { roles: ['admin', 'trainingProvider', 'developer'] },
);
