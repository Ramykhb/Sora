const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');
const vm = require('node:vm');

const source = ts.transpileModule(fs.readFileSync(require.resolve('../src/lib/camera-feedback.ts'), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS },
}).outputText;
const moduleExports = {};
vm.runInNewContext(source, { exports: moduleExports });
const feedback = moduleExports.cameraFeedback;
const historical = moduleExports.isHistoricalQuestion;

test('historical questions do not request a fresh camera view', () => {
  for (const question of [
    'What did I pass earlier?',
    'What did I see before entering the room?',
    'What did I see before lunch?',
    'Where was my backpack five minutes ago?',
    'Qu’ai-je vu avant le déjeuner ?',
    'What was on the sign five minutes ago?',
    'Did I see a backpack in the last fifteen minutes?',
    'Qu’ai-je vu il y a cinq minutes ?',
    'ماذا رأيت قبل خمس دقائق؟',
    'شو شفت من خمس دقايق؟',
    'What did I see around 2:30 PM?',
    'What did I see at 2:30 PM?',
    'Qu’ai-je vu vers 14 h 30 ?',
    'ماذا رأيت حوالي الساعة ٢:٣٠ مساءً؟',
  ]) assert.equal(historical(question), true);
  assert.equal(historical('What is in front of me?'), false);
});

test('spatial questions remain current-view questions', () => {
  for (const question of [
    "What's around me?",
    'What is around the corner?',
    'What about that chair?',
    'What is between the door and the chair?',
    'Is there an obstacle before me?',
    'What is before the stairs?',
    'Is there a curb before the road?',
    'Qu’y a-t-il avant l’escalier ?',
    'شو في قبل الدرج؟',
    'What is between 2 doors and 3 chairs?',
    'About how far is the door?',
    'Qu’y a-t-il vers la porte ?',
    'Qu’y a-t-il entre la porte et la chaise ?',
    'Est-ce qu’il y a une chaise ?',
    'ماذا يوجد حوالي الباب؟',
    'ماذا يوجد بين الباب والكرسي؟',
    'ماذا يوجد ضمن خمس دقايق؟',
  ]) assert.equal(historical(question), false, question);
});

test('camera advice names a view problem only when the answer supports it', () => {
  assert.match(feedback(true, "The ground isn't visible in this view."), /tilt the camera slightly downward/);
  assert.match(feedback(true, 'The image is too dark to identify the sign.'), /better light/);
  assert.match(feedback(true, 'The object is blurry.'), /hold the camera steady/i);
  assert.match(feedback(true, 'The object is cut off.'), /center it in the frame/);
});

test('recapture advice follows the answer language', () => {
  assert.match(feedback(true, 'Le sol n’est pas visible.', [], true, 'fr'), /Inclinez légèrement/);
  assert.match(feedback(true, 'L’image est floue.', [], true, 'fr'), /Tenez la caméra immobile/);
  assert.match(feedback(true, 'الصورة مظلمة.', [], true, 'ar'), /إضاءة أفضل/);
  assert.match(feedback(true, 'جزء من الهدف خارج الإطار.', [], true, 'ar'), /وسط الإطار/);
  assert.match(feedback(true, 'I cannot identify it confidently.', [], true, 'fr'), /centrez ce que vous voulez identifier/);
});

test('uncertainty alone receives neutral guidance and certain answers receive none', () => {
  const generic = feedback(true, 'I cannot identify it confidently.', ['quality_override']);
  assert.match(generic, /center what you want to identify/);
  assert.doesNotMatch(generic, /is too dark|ground isn't visible/);
  assert.equal(feedback(false, 'The ground is clearly visible.'), null);
  assert.equal(feedback(true, 'No nearby place found.', [], false), null);
  assert.match(feedback(true, 'I could not get a fresh frame.', ['current_view_timeout']), /fresh view/);
});

test('structured feedback wins over answer text and respects the active task', () => {
  const { answerFeedback } = moduleExports;
  const answer = { uncertain: true, question: 'Where is the laptop?', answer: "The ground isn't visible.",
    evidence_frame_ids: ['view'], processing_warnings: ['too_blurry'], language: 'en' };
  assert.match(answerFeedback(answer), /hold the camera steady/i);
  assert.doesNotMatch(answerFeedback({ ...answer, processing_warnings: [] }), /tilt/);
  assert.equal(answerFeedback({ ...answer, uncertain: false }), null);
  assert.equal(answerFeedback({ ...answer, processing_warnings: ['historical_evidence', 'too_dark'] }), null);
  assert.equal(answerFeedback({ ...answer, question: 'What was on the sign yesterday?', processing_warnings: ['historical_evidence', 'ocr_unreadable'] }), null);
  assert.match(answerFeedback({ ...answer, question: 'Read the sign.', answer: 'It might say "too dark".', processing_warnings: [] }), /keep the text in view/i);
  assert.match(answerFeedback({ ...answer, evidence_frame_ids: [], processing_warnings: ['current_view_unavailable'] }), /fresh view/);
});

test('OCR guidance describes actual limitations in all three languages', () => {
  const { readingFeedback } = moduleExports;
  for (const [lang, dark, blur, crop, timeout] of [
    ['en', /enough light/, /hold the camera steady/i, /may be outside/, /timed out/i],
    ['fr', /lumière/, /caméra immobile/, /peut-être hors/, /délai/i],
    ['ar', /الإضاءة/, /ثبّت الكاميرا/, /قد يكون/, /انتهت مهلة/],
  ]) {
    assert.match(readingFeedback('', ['ocr_unreadable', 'too_dark'], lang).tip, dark);
    assert.match(readingFeedback('', ['ocr_unreadable', 'too_blurry'], lang).tip, blur);
    assert.match(readingFeedback('EXIT', ['ocr_partial', 'ocr_possible_crop'], lang).tip, crop);
    assert.match(readingFeedback('', ['ocr_timeout', 'too_blurry'], lang).status, timeout);
    assert.equal(readingFeedback('Text reads "too dark"', ['too_dark'], lang).tip, null);
    assert.notEqual(readingFeedback('', ['ocr_unavailable'], lang).status, readingFeedback('', [], lang).status);
  }
});

test('camera state confirms recovery only after a previous connected outage', () => {
  const connection = new moduleExports.CameraConnectionFeedback();
  assert.equal(connection.confirm(false), null);
  assert.equal(connection.confirm(true), null);
  assert.equal(connection.confirm(false), 'unavailable');
  assert.equal(connection.confirm(false), null);
  assert.equal(connection.confirm(true), 'recovered');
  assert.equal(connection.confirm(true), null);
});

test('automatic detection errors identify Gemini quota without blaming captioning', () => {
  const { obstacleFailureMessage } = require('../src/lib/camera-feedback.ts');
  assert.match(obstacleFailureMessage('gemini_quota_exhausted'), /Gemini detection quota is exhausted/);
  assert.match(obstacleFailureMessage('gemini_timeout'), /timed out/);
  assert.match(obstacleFailureMessage('gemini_unavailable'), /Retrying automatically/);
});
