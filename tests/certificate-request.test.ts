import test from 'node:test';
import assert from 'node:assert/strict';
import { driveFileId, parseCertificateRequest, singleEmail } from '../lib/services/certificateRequestRules';
import { renderCertificateRequest } from '../lib/email/certificateRequestTemplate';

const source = 'a'.repeat(64);
const selection = { funded: true, nonFunded: true, mmsStatus: 'none', mmsRecipient: null };
test('request accepts one identifier and an optional code only', () => {
  assert.deepEqual(parseCertificateRequest({identity:'  Teo   Mei ', source, ...selection, to:'other@example.org', manual_override:true}),
    {identity:'Teo Mei', source, ...selection, courseCode:''});
  assert.deepEqual(parseCertificateRequest({identity:'learner@example.org', source, ...selection, courseCode:' WSQ-1 '}),
    {identity:'learner@example.org', source, ...selection, courseCode:'WSQ-1'});
  for (const identity of [null, ' ', 'S1234567X', 'x@y', 'a@b.co,c@d.co', 'test\nother', ['Name']]) {
    assert.equal(parseCertificateRequest({identity, source, ...selection}), null);
  }
  assert.equal(singleEmail('bad@account.invalid'), false);
  assert.equal(singleEmail('name,other@example.org'), false);
});

test('require a course type and only accept an MMS result for non-funded requests', () => {
  const base = {identity:'Learner', source, ...selection};
  assert.equal(parseCertificateRequest({...base, funded:false, nonFunded:false}), null);
  assert.equal(parseCertificateRequest({...base, nonFunded:'true'}), null);
  assert.equal(parseCertificateRequest({...base, mmsStatus:'links'}), null);
  assert.equal(parseCertificateRequest({...base, mmsStatus:'empty', mmsRecipient:'x@example.org'}), null);
  assert.equal(parseCertificateRequest({...base, nonFunded:false, mmsStatus:'links', mmsRecipient:source})?.mmsStatus, 'none');
});

test('only Drive file links can appear, never the generation marker', () => {
  assert.equal(driveFileId('https://drive.google.com/file/d/abc-def/view?usp=sharing'), 'abc-def');
  assert.equal(driveFileId('https://drive.google.com/open?id=abc-def'), 'abc-def');
  for (const url of [null,'__generating__','https://drive.google.com.fake/file/d/id/view','https://other.com/open?id=bad']) {
    assert.equal(driveFileId(url), null);
  }
});

test('certificate email has one clickable link per PDF and escapes learner names', () => {
  const links = ['one','two'].map(id=>'https://drive.google.com/file/d/'+id+'/view');
  const message = renderCertificateRequest('TAN <MARK> & ONG', links);
  assert.match(message.html, /TAN &lt;MARK&gt; &amp; ONG/);
  assert.ok(message.text.includes(links.join('\n')));
  for (const link of links) assert.ok(message.html.includes('href="'+link+'"'));
  assert.match(message.text, /75%/);
  assert.match(message.text, /4–5 weeks/);
  assert.match(message.text, /wa.me\/6588666375/);
  assert.equal(message.subject, 'Certificate Link (WSQ Funded; TGS-xxxxxxxxxx)');
  const old = renderCertificateRequest('NAME', links, 'Your requested certificate links',
    '{LEARNER_NAME}\n{CERTIFICATE_LINKS}\nYou may also view and download your certificates anytime from your Profile in the LMS portal.');
  const custom = renderCertificateRequest('NAME', links, 'New', '{LEARNER_NAME}\n{CERTIFICATE_LINKS}');
  assert.equal(old.subject, message.subject);
  assert.equal(custom.subject, 'New');
  assert.ok(custom.text.startsWith('NAME\n'+links.join('\n')));
  for (const mail of [message,old,custom]) {
    assert.equal(mail.html.split('href="https://lms-tms.tertiaryinfotech.com/"').length,2);
    assert.match(mail.text,/Certificate History in your learner dashboard/);
    assert.doesNotMatch(mail.text,/your Profile|learnerlogin/);
  }
});
