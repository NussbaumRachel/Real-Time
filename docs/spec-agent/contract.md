# Spec agent: from an idea to an approved spec, with the client

The developer writes an idea. The agent returns conclusions, a first spec and questions. The developer edits and sends the questions. The client answers in a separate area. The agent updates the spec, asks more if needed, and works in approved client requests. The developer approves.

This replaces the part 1 contract. Part 1 was never committed or deployed, so its tables, endpoints and screen may be changed freely, with no migration from them. Databases from before part 1 must still open.

The clickable prototype shows the agreed screens, wording and behavior: `../spec-agent/prototype/index.html` (outside this repository). Where it differs from this contract, the contract wins.

**Out of scope:** PRD/ERD documents and downloads, splitting into tasks, video, a real email provider, several specs per project, files on requests.

## Terms

- **Stage** (`stage`): `IDEA` (no usable result yet) → `REVIEW` → `CLIENT` → back to `REVIEW` after the client submits → `APPROVED`.
- **Run**: background agent work on the spec, `ANALYZE` or `UPDATE`. One per spec at a time. Chat is separate and may run alongside.
- **Pending work**: submitted answers not yet integrated, and requests in `ACCEPTED`.

## Permissions

- Every signed-in employee who can see the project (`visibleProject`) can read and act. One function. Not available to personal access tokens.
- A client is not an employee and has no employee session. Client endpoints live under `/api/client`, mounted before the employee `auth`, with their own cookie. A client cookie never works on another path, and an employee cookie never works on client paths.
- Every client query is limited to the spec of the session's client row. Anything else is `404`, the same as if it did not exist.
- Never returned to a client: guidance, idea, conclusions, sections, developer questions, unsent questions, chat, outbox, other clients, `finalText` before a decision, agent errors.

## Tables

- `project_specs`: `id`, `project_id` UNIQUE, `idea`, `idea_changed`, `guidance`, `stage`, `conclusions` JSON, `revision` integer, `share_status` 0/1 default 0, `run_id`, `run_kind`, `run_error`, `chat_run_id`, `analyzed_at`, `approved_at`, `approved_by_id`, `created_by_id`, `created_at`, `updated_at`.
- `spec_questions`: `id`, `spec_id`, `position`, `topic`, `text`, `hint` '', `audience` CLIENT|DEVELOPER, `required`, `type`, `options` JSON, `allow_other`, `edited` (created or changed by a developer), `is_new` (added by the agent in an update, until sent, edited or answered), `request_id`, `sent_at`, `answer` JSON, `answered_by`, `submitted_at`, `asked_text`, `answer_text`, `integrated_at`, `deleted_at`, `created_at`, `updated_at`.
- `spec_sections`: `id`, `spec_id`, `position`, `title`, `body`, `revision`, `updated_by_agent`, `deleted_at`, `updated_at`.
- `spec_versions`: `id`, `spec_id`, `number`, `reason`, `approved` 0/1, `content` JSON `{conclusions, sections: [{title, body}]}`, `created_by_id` null, `created_at`.
- `spec_requests`: `id`, `spec_id`, `client_id`, `text`, `final_text`, `status`, `note` (what changed in the spec), `decided_by_id`, `decided_at`, `created_at`.
- `spec_messages`: `id`, `spec_id`, `role` DEVELOPER|AGENT, `author_id`, `text`, `failed` 0/1, `proposal` JSON, `proposal_status`, `created_at`.
- `spec_files`: `id`, `spec_id`, `question_id` null, `kind` FILE|LINK, `name`, `size`, `url`, `client_id` null, `employee_id` null, `created_at`. Content is on disk in the upload folder under the id. A row with `employee_id` is something the developer shared with the client.
- `spec_clients`: `id`, `spec_id`, `name`, `email` (lowercase), `active`, `invite_version`, `invited_at`, `last_login_at`, `code_hash`, `code_expires_at`, `code_attempts`, `code_sent_at`, `created_at`. UNIQUE(`spec_id`, `email`).
- `spec_client_sessions`: `token_hash` PK, `client_id`, `expires_at`, `created_at`.
- `spec_client_code_log`: `client_id`, `created_at` (for the hourly limit; old rows may be cleaned).
- `spec_outbox`: `id`, `spec_id`, `to_email`, `subject`, `body`, `status` SAVED|SENT|FAILED, `error`, `created_at`.

Index every foreign key used in a lookup. Employee references are added to the existing "can this employee be deleted" checks where that list needs it. Client actions are audited with actor `client:<id>`.

## Questions and answers

`type`: `TEXT`, `SINGLE`, `MULTI`, `YESNO`, `NUMBER`, `DATE`.

- `SINGLE`/`MULTI`: 2 to 12 different trimmed options, each up to 200 characters. `allowOther` only for them. Other types: `options` is `[]` and `allowOther` false.
- `Answer = {value: string | string[] | null; other: string | null; note: string; unsure: boolean}`

| Type | `value` |
|---|---|
| `TEXT` | string up to 10,000 |
| `SINGLE` | one of the options, or null with `other` |
| `MULTI` | array of different options, may be empty with `other` |
| `YESNO` | `"כן"` or `"לא"` |
| `NUMBER` | plain decimal string such as `"12"` or `"-3.5"`, up to 20 characters |
| `DATE` | real date `YYYY-MM-DD` |

- `other` up to 1,000, only with `allowOther`; in `SINGLE` it excludes `value`. `note` up to 2,000, always `''` for `TEXT`. An answer that doesn't fit is `400`.
- An empty answer (blank value, no `other`) is allowed as a draft and clears it. A question counts as **answered** with a value, an `other`, a file, or `unsure`. A note alone is not an answer.
- `answerText` is computed by the server: options in their order joined by `, `, then `אחר: …`, dates as `DD.MM.YYYY`, then `. הערה: …`. `unsure` with nothing else gives `אין לי תשובה כרגע`; with a file only, `צורף קובץ`.
- On submission `asked_text` and `answer_text` are frozen. They never change afterwards, and a submitted answer is never deleted by an analysis.
- After submission `type`, `options`, `allowOther` and `audience` are `409` ("כבר ניתנה תשובה. אפשר להוסיף שאלה חדשה."). `text`, `hint`, `topic`, `required` can change.
- Before submission a change of type or options keeps the draft answer only if it still fits. A sent question whose audience changes to `DEVELOPER` is unsent.
- Delete is soft and can be undone with `restore`. A question tied to a request in `NEEDS_INFO` can't be deleted (`409`).
- Up to 100 live questions and 60 live sections per spec. `text` 1–2,000, `hint` up to 1,000, `topic` 1–100, section `title` 1–200, `body` up to 50,000.

## Moving between stages

- **Send** (`REVIEW` or `CLIENT`): needs at least one unsent client question and one active client. Marks them sent, stage becomes `CLIENT`, one email with the personal link goes to each active client, however many questions there are. An email failure keeps the questions sent and is shown to the developer.
- **Back** (`POST back`): `CLIENT` → `REVIEW` takes back every sent question that was not submitted; draft answers and files stay and reappear when sent again. `APPROVED` → `REVIEW` opens the spec again; the approved version is kept. Otherwise `409`. When an edit leaves no open question with the client, the stage returns to `REVIEW` by itself. Going back to the idea is only navigation on the screen.
- **Client submit**: every sent, unsubmitted question. A missing required answer is `400` with `{missing: [questionId]}` and nothing is submitted. A second submit with nothing open is `409`. Stage becomes `REVIEW` and an update run starts. Follow-up questions still being prepared are dropped.
- **Developer submit**: every answered, unsubmitted developer question. Any stage but `IDEA`. In `APPROVED` it is `409`.
- **Approve** (`REVIEW` only): body has the `revision` that was on screen; another one is `409`. `409` with the first blocker while `blockers` is not empty. Saves an approved version.
- `blockers` (Hebrew texts, computed): a run in progress; pending work; idea changed since the analysis; a request in `WAITING` or `NEEDS_INFO`; an unsubmitted client question; an unsubmitted required developer question.
- Accepting a client request in `APPROVED` moves the stage to `REVIEW`.
- Content and question edits, analysis and idea changes are `409` in `APPROVED` ("האפיון אושר. חזרו לשלב העריכה כדי לשנות אותו."). Guidance, clients, sharing, chat messages and requests still work. Applying a proposal in `APPROVED` is `409`.

`revision` goes up on every change of conclusions, sections or questions, including answers submitted.

## Runs

- Starting a run sets a new `run_id`, `run_kind`, and clears `run_error`. A result or error is stored only while the row still has that id. On finish `run_id` and `run_kind` become null.
- `run_error` stays until the next run starts. On server start every row with a run gets the error "הפעולה הופסקה כי השרת הופעל מחדש. אפשר לנסות שוב.", and an interrupted chat gets a failed agent message.
- Unexpected errors are logged on the server without texts from the client; the stored message is general. No AI service: data is saved, the action that needed it leaves `run_error` with the existing "not configured" message.
- **ANALYZE**: in `IDEA`, or `REVIEW` on request. A failure keeps the previous content. On success in one transaction: if sections exist, a version is saved first; conclusions and sections are replaced; questions that are unedited, unsent, unsubmitted, without an answer and not tied to a request are replaced; all others stay. All live questions kept are in the input, so they aren't asked again. `IDEA` becomes `REVIEW`. Clears `idea_changed`.
- **UPDATE**: takes all pending work together. It starts after a submit, after accepting a request, or on `POST update` (retry). If a run is active, the new work waits and a run starts when it ends. After a success a new run starts only if there is newer pending work.
- The update result in one transaction: a version is saved, listed sections are changed or added, new questions are added as `is_new` and unsent, the submitted answers in the input get `integrated_at`, and every request in the input becomes `INTEGRATED` (with a note) or `NEEDS_INFO` (with one linked question). A request missing from the result makes the result invalid.
- If a section that the result changes was edited or deleted while it ran, the whole result is dropped and the run repeats with fresh input, up to 2 times, then fails with a clear message.
- If the stage is `APPROVED` when an update ends (can't normally happen), drop the result.

## Follow-up questions while the client answers

A topic of questions has one setting, `direct` (default true, table `spec_topics`: `spec_id`, `topic`, `direct`, `run_id`, `runs`, `asked_hash`).

- **Direct**: when the client continues from the topic, the agent reads the answers saved so far and may add questions that go to the client at once (`follow_up`), or skip questions that no longer matter. Answers stay open for changes until the client submits.
- **Not direct**: the agent isn't called when the topic ends. Follow-ups come from the update after submission and wait for the developer, as before. A question about such a topic that the agent raises elsewhere also waits for the developer.
- After submission every new question waits for the developer, in any topic.
- The setting can be changed until approval and applies at once, also to a result on its way. A renamed topic keeps its setting.
- A run starts only in `CLIENT`, when every required question of the topic is answered and the answers changed since they were last read. One run per topic; a newer one replaces it. Limits between submissions: 5 questions per run, 8 per topic, 20 in total, 6 runs per topic; 20 calls per client in 10 minutes.
- Only a sent question of a direct topic, without an answer or file, not edited by a developer and not tied to a request can be skipped (`skip_note` holds the reason). The client no longer sees it, it doesn't block approval, and the developer sees the reason and can ask it anyway. The agent can bring it back when an answer changes; in a topic that is no longer direct it waits for the developer. An answer or file that arrives for a skipped question while the spec is with the client brings it back by itself, so nothing typed is lost.
- When the questions leave the client (submission, back, or an edit that ends the stage) a run in progress is dropped.
- A failure is never shown to the client, who goes on with the existing questions. It is logged without client text.
- What the agent writes here reaches the client unread. So its input has only the project name, the idea and what this client was already asked and answered: no guidance, sections, conclusions, developer questions or unsent questions. A submitted question goes in with the wording the client saw, without its topic and hint, which may have been edited since. The idea is the only internal text in it, and the agent is told not to quote it.

## Client requests

`WAITING` → `ACCEPTED` or `REJECTED`. `ACCEPTED` → `INTEGRATED` or `NEEDS_INFO`. `NEEDS_INFO` → `ACCEPTED` when its question is submitted. `REJECTED` → `WAITING` with `reopen`. `NEEDS_INFO` → `REJECTED` is allowed and soft-deletes its unsubmitted question.

Accepting takes the final wording; the client's original is never changed. Accepting alone does not change the spec. The client sees: received, approved and in progress (`ACCEPTED`, `NEEDS_INFO`), in the spec, or not now, plus `finalText` when it differs.

## Developer API

Base `/api/projects/:id/spec-agent`. Every change returns `Spec` unless noted. No spec yet: `404`, except GET and POST on the base.

| Method and path | Body | Notes |
|---|---|---|
| `GET /` | | `{aiEnabled, mailEnabled, spec: Spec \| null}` |
| `POST /` | `{idea, guidance?}` | `201`; `409` if exists; starts ANALYZE |
| `PATCH /` | `{idea?, guidance?, shareStatus?}` | `idea` is `409` during a run |
| `POST /analyze` | | `202`; `409` during a run or outside `IDEA`/`REVIEW`; `503` without AI |
| `POST /update` | | `202`; retry pending work; `409` during a run or with none; `503` without AI |
| `POST /questions` | `{topic, text, hint?, audience, required, type, options?, allowOther?}` | `201`; placed after the last question of that topic |
| `PATCH /questions/:qid` | any of those fields | |
| `DELETE /questions/:qid`, `POST /questions/:qid/restore` | | |
| `POST /questions/:qid/move` | `{direction: -1 \| 1}` | among questions of the same topic |
| `POST /questions/:qid/unskip` | | the question waits for the next send |
| `PUT /topics` | `{topic, direct}` | `404` when no question has this topic |
| `PUT /questions/:qid/answer` | `Answer` | developer questions only |
| `POST /answers/submit` | | `409` if nothing is answered |
| `POST /sections` | `{title, body?}` | `201` |
| `PATCH /sections/:sid` | `{title?, body?, revision}` | section `revision`; `409` if it changed |
| `DELETE /sections/:sid`, `POST /sections/:sid/restore` | | |
| `POST /send`, `POST /back` | | |
| `POST /approve` | `{revision}` | |
| `GET /versions`, `GET /versions/:vid` | | `Version[]`, `Version & {content}` |
| `POST /requests/:rid/accept` | `{text}` | 1–5,000 |
| `POST /requests/:rid/reject`, `/reopen` | | |
| `POST /clients` | `{name, email}` | `201`; `409` on the same email; up to 20 |
| `PATCH /clients/:cid` | `{name?, active?}` | `active: false` deletes sessions and code; every deactivation makes old links invalid |
| `POST /clients/:cid/invite` | | sends the link by email; `409` if not active |
| `GET /mails` | | `Mail[]`, last 50, newest first |
| `POST /files` | raw, like existing uploads | `201`; shares with the client |
| `POST /links` | `{title, url}` | `201`; `http`/`https` only |
| `DELETE /files/:fid` | | only items the developer shared |
| `GET /files/:fid` | | any file of this spec |
| `GET /chat` | | `{running, messages: Message[]}` |
| `POST /chat` | `{text, questionId?}` | `202` `{running, messages}`; 1–4,000; `409` while one is running; `503` without AI |
| `POST /chat/:mid/apply`, `/dismiss` | | `Spec`; `409` if not `PENDING` |

Also `GET /api/spec-agent/attention` → `[{projectId, text}]`: visible projects with a waiting request, a run error, or open required developer questions.

```ts
interface Spec {
  projectId: string; projectName: string; idea: string; ideaChanged: boolean; guidance: string;
  stage: 'IDEA' | 'REVIEW' | 'CLIENT' | 'APPROVED';
  run: { kind: 'ANALYZE' | 'UPDATE' } | null; runError: string | null; pendingWork: boolean;
  revision: number; blockers: string[]; shareStatus: boolean;
  conclusions: string[]; sections: Section[]; questions: Question[]; requests: ClientRequest[];
  topics: { topic: string; direct: boolean; working: boolean }[];
  clients: Client[]; sharedFiles: SpecFile[];
  analyzedAt: string | null; approvedAt: string | null; approvedByName: string | null; createdByName: string | null; updatedAt: string;
}
interface Section { id: string; title: string; body: string; revision: number; updatedByAgent: boolean }
interface Question {
  id: string; topic: string; text: string; hint: string; audience: 'CLIENT' | 'DEVELOPER'; required: boolean;
  type: QuestionType; options: string[]; allowOther: boolean; isNew: boolean; requestId: string | null;
  sent: boolean; answered: boolean; submitted: boolean; integrated: boolean;
  followUp: boolean; skipNote: string | null;
  answer: Answer | null; answerText: string | null; askedText: string | null; files: SpecFile[];
}
interface ClientRequest { id: string; clientName: string; text: string; finalText: string | null;
  status: 'WAITING' | 'ACCEPTED' | 'NEEDS_INFO' | 'INTEGRATED' | 'REJECTED'; note: string | null; questionId: string | null; createdAt: string }
interface Client { id: string; name: string; email: string; active: boolean; invitedAt: string | null; lastLoginAt: string | null }
interface SpecFile { id: string; kind: 'FILE' | 'LINK'; name: string; size: number | null; url: string | null }
interface Version { id: string; number: number; reason: string; approved: boolean; createdByName: string | null; createdAt: string }
interface Mail { id: string; to: string; subject: string; body: string; status: 'SAVED' | 'SENT' | 'FAILED'; error: string | null; createdAt: string }
interface Message { id: string; role: 'DEVELOPER' | 'AGENT'; authorName: string | null; text: string; failed: boolean; createdAt: string;
  proposal: { status: 'PENDING' | 'APPLIED' | 'DISMISSED'; items: { title: string; before: string | null; after: string | null }[] } | null }
```

While a question is not submitted the developer sees `answered` for a client question, but `answer`, `answerText` and `files` stay empty until the client submits. `LINK` has `url`; `FILE` is opened through the files endpoint.

`before`/`after` are plain readable texts built by the server (question text, type name and options one per line, or the section text). `null` before means added, `null` after means deleted.

Socket: every change emits `project:spec` `{projectId}` to room `all`. A client submit or a new client request also emits `spec:notice` `{projectId, message}` to `user:<created_by_id>`.

## Client access and API

- Personal link: `${clientBaseUrl}/client#<clientId>.<signature>`. The signature is an HMAC with a key derived from `jwtSecret` for this purpose only, over client id and `invite_version`; compared in constant time. It is after `#`, so it never reaches server logs. The link alone gives no access.
- `AppConfig.clientBaseUrl`, from `CLIENT_BASE_URL`, default `http://localhost:<port>`. In production without it, send and invite are `409`.
- Code: 6 digits from `crypto`, stored hashed, 10 minutes, one use, 5 wrong attempts and it is dead. A new code replaces the old. At least 30 seconds between codes and 6 an hour per client, otherwise `429`.
- Session: random token, stored hashed, 14 days, cookie `client_token`: `httpOnly`, `sameSite: 'strict'`, `secure` in production, `path: '/api/client'`. Every request checks session, `active` and that the project is active.
- IP rate limit on the two sign-in endpoints; a limit per client on writes and uploads.

Base `/api/client`:

| Method and path | Body | Result |
|---|---|---|
| `POST /auth/request-code` | `{invite}` | `{emailHint, name}`, such as `y***@example.com`; bad or cancelled link `404` |
| `POST /auth/verify` | `{invite, code}` | `{ok: true}` and the cookie; otherwise `401` with one general message |
| `POST /auth/logout` | | `{ok: true}` |
| `GET /project` | | `ClientProject`; `401` when not signed in |
| `PUT /answers/:qid` | `Answer` | `ClientQuestion`; sent and unsubmitted only, otherwise `409` |
| `POST /answers/:qid/files` | raw | `201 ClientQuestion`; up to 10 per question |
| `DELETE /files/:fid` | | `ClientQuestion`; own answer files, before submission |
| `GET /files/:fid` | | files shared by the developer, and answer files of this spec |
| `POST /topics/continue` | `{topic}` | `ClientProject`; `thinking` has the topic if the agent started |
| `POST /submit` | `{questions: [{id, stamp}]}` | `ClientProject`. What was on screen; if it is not exactly the open questions with the same content, `409` with `{changed: true}` and nothing is submitted |
| `POST /requests` | `{text}` | `201 ClientProject`; 1–5,000; up to 50 in `WAITING` |

```ts
interface ClientProject {
  projectName: string; clientName: string;
  statusText: string | null;            // only with shareStatus
  questions: ClientQuestion[];          // sent and unsubmitted, in the developer's order
  submittedCount: number;               // submitted so far
  liveTopics: string[];                 // direct topics with open questions
  thinking: string[];                   // topics the agent is preparing questions for now
  requests: { id: string; text: string; finalText: string | null; status: 'RECEIVED' | 'IN_PROGRESS' | 'INTEGRATED' | 'REJECTED'; createdAt: string }[];
  files: SpecFile[];                    // shared by the developer
}
interface ClientQuestion { id: string; stamp: string;  // changes with the question's content
  topic: string; text: string; hint: string; required: boolean; type: QuestionType;
  options: string[]; allowOther: boolean; answer: Answer | null; answered: boolean; files: SpecFile[] }
```

Several people of one client share the same answers; the last save wins. Requests show to all of them.

**Files.** Clients may upload `pdf, doc, docx, xls, xlsx, csv, txt, png, jpg, jpeg, webp`, up to 20MB, checked on the server by name. The developer: existing upload rules, up to 100 files per spec in total. Images and PDF open inline, everything else is a download. `nosniff`, `sandbox` CSP, and no path from the client is ever used on disk.

**Email.** `AppConfig.mailer?: ((m: {to, subject, text}) => Promise<void>) | null`. Every email is written to the outbox. Without a mailer it stays `SAVED` with its full text, so the flow can be tried locally. With a mailer it becomes `SENT` or `FAILED`, and a sign-in code is replaced by `••••••` in the stored body. `mailEnabled` tells the screen which. No provider is included; `index.ts` passes `null`.

Client HTML is a separate page. The server sends `client.html` for `GET /client` (before the fallback to `index.html`).

## AI service

`server/src/services/aiSpec.ts` exports the types and `createClaudeSpecAgent(client?): SpecAgent`. `AppConfig.specAgent?: SpecAgent | null` replaces `specAnalyzer`.

```ts
export type QuestionType = 'TEXT' | 'SINGLE' | 'MULTI' | 'YESNO' | 'NUMBER' | 'DATE';
export interface QuestionDraft { topic: string; text: string; hint: string; audience: 'CLIENT' | 'DEVELOPER'; required: boolean; type: QuestionType; options: string[]; allowOther: boolean }
export interface AgentQuestion extends QuestionDraft { id: string; submitted: boolean; sent: boolean; answerText: string | null; askedText: string | null }
export interface AgentFile { id: string; questionId: string; name: string; mime: string; data: Buffer | null }  // null: too large or a kind the agent can't read
export interface AgentContext { projectName: string; existingSpec: string; idea: string; guidance: string; conclusions: string[]; sections: { id: string; title: string; body: string }[]; questions: AgentQuestion[]; requests: { text: string; status: string }[] }
export interface AnalyzeResult { conclusions: string[]; sections: { title: string; body: string }[]; questions: QuestionDraft[] }
export interface UpdateInput extends AgentContext { newAnswerIds: string[]; files: AgentFile[]; acceptedRequests: { id: string; text: string }[] }
export interface UpdateResult {
  sections: { id: string | null; title: string; body: string }[];   // changed (id) or new (null) only, full body
  questions: QuestionDraft[];
  requests: { id: string; note: string; question: QuestionDraft | null }[];  // question: missing info, not integrated yet
  unreadFileIds?: string[];   // only the name reached the agent; shown to the developer as `agentUnread` on the file
}
export type ProposalOp =
  | { op: 'ADD_QUESTION'; question: QuestionDraft }
  | { op: 'UPDATE_QUESTION'; questionId: string; question: QuestionDraft }   // full new value
  | { op: 'DELETE_QUESTION'; questionId: string }
  | { op: 'ADD_SECTION'; title: string; body: string }
  | { op: 'UPDATE_SECTION'; sectionId: string; title: string; body: string }
  | { op: 'DELETE_SECTION'; sectionId: string };
export interface ChatInput extends AgentContext { history: { role: 'DEVELOPER' | 'AGENT'; text: string }[]; message: string; questionId: string | null }
export interface ChatResult { reply: string; proposal: ProposalOp[] }     // empty: no proposal
export interface InterviewInput { projectName: string; idea: string; topic: string; maxQuestions: number;
  questions: (Omit<QuestionDraft, 'audience'> & { id: string; answerText: string | null; skipped: boolean; canSkip: boolean })[] }
export interface InterviewResult { questions: QuestionDraft[]; skip: { id: string; reason: string }[]; resume: string[] }
export interface SpecAgent { analyze(c: AgentContext): Promise<AnalyzeResult>; update(i: UpdateInput): Promise<UpdateResult>; interview(i: InterviewInput): Promise<InterviewResult>; chat(i: ChatInput): Promise<ChatResult> }
```

Also exported and used by both the router and the service: `cleanQuestion(q): QuestionDraft | null`, which trims, enforces the limits above and turns a choice question with fewer than 2 options into `TEXT`.

- Every text from people, files or earlier output is data, wrapped in tags with `<` escaped. Only the project guidance and the developer's chat message may direct the agent, within the fixed rules.
- Guidance is internal: never repeated in sections, `CLIENT` questions or their hints.
- The agent picks the type that fits: `YESNO` for a real yes/no, `SINGLE`/`MULTI` with short concrete options when the likely answers are known, `allowOther` when the list may be partial, `TEXT` when the answer is a description.
- `CLIENT` questions are in a business owner's language with no technical terms; technology goes to `DEVELOPER`. One subject each, no duplicates of existing questions, only what changes what gets built.
- Sections: plain Hebrew, short, unconfirmed things marked "הנחה:". An answer that contradicts the spec becomes a question, not a silent overwrite. "אין לי תשובה כרגע" is not a decision: mark an assumption, ask the developer, or leave it open.
- An update changes only what the new answers and accepted requests require. A request lacking information that changes what is built returns one question to whoever can answer.
- An unreadable file is mentioned in a question to the developer when it matters.
- Chat answers in Hebrew, briefly, and never claims a change was made: changes are only a proposal to apply. It can't send, approve, share or decide on requests. It doesn't propose changing the type of a submitted question.
- Conclusions 3–10, analysis sections 3–15, analysis questions up to 25, update questions up to 15, up to 20 operations in a proposal. Enforced in code. Unknown ids, a refusal, a cut or an incomplete answer is an error.
- Images up to 5MB and PDFs up to 20MB are sent as content, `txt`/`csv` as text up to 100,000 characters; 22MB in total. Others: name only. If the service rejects the request, one file is dropped at a time.

The router checks a proposal again when applying: all operations or none, `409` if a question or section in it changed since the chat run started (keep the base values in the stored proposal).

## Screens

Text is always shown as text, never as HTML. Unsaved typing survives live updates. Hebrew RTL, usable at 375px, labels on every field, errors with `role="alert"`. The wording for the developer is "המפתח". Follow the prototype's layout and calm look; no new libraries.

**Developer** (`client/src/views/spec/`, entry `ProjectSpecAgent.tsx`). The project card shows a short status and a button that opens the agent as a full page in the projects tab, with a way back. A badge on the card from `attention`. The page has:
- No spec: explanation, idea, guidance, start.
- Steps "הרעיון, בדיקה ועריכה, אצל הלקוח, אפיון מאושר". Earlier steps are buttons: "הרעיון" opens the idea tab; "בדיקה ועריכה" from the client stage or from an approved spec asks for confirmation and calls `back`.
- Tabs: questions by topic (edit in place with type and options, add, delete with undo, up/down, answer developer questions, "לשאול את הסוכן"); the spec (conclusions, editable sections, versions); client requests (approve, change and approve, reject with undo, the agent's question); idea and guidance with new analysis; the client (people, invite, status sharing, shared files and links, emails: "נשמר במערכת, לא נשלח" without a mail service).
- Bottom bar with the state and the one next action: preview and send, submit my answers to the agent, retry after a run error, or approve. Blockers in words.
- Chat panel beside the page, a drawer when narrow; proposals as before/after with "להחיל" and "לא עכשיו".

**Client** (`client/client.html`, `client/src/clientArea/`, a separate Vite entry that imports nothing from the internal screens). Sign-in: "שליחת קוד" to the hinted address, then the code. Then as in the prototype: one topic per page, a short wait for follow-up questions after a direct topic (with "להמשיך בלי לחכות"), progress, saved automatically with a visible state, files, "אין לי תשובה כרגע", summary before "סיימתי", requests, shared files. Refreshes every 30 seconds and on focus without touching what is being typed. Lost access or session returns to a clear message.

Shared pieces, owned by the client area and used by the developer screen:

```tsx
// client/src/clientArea/AnswerField.tsx
<AnswerField question={{id, type, options, allowOther}} value={Answer | null} onChange={(a: Answer) => void} disabled={boolean} labelledBy={string} />
// client/src/clientArea/ClientQuestions.tsx  - the topic pages; `preview` disables every input and needs no server
<ClientQuestions project={ClientProject} preview={boolean} onChange={() => void} />
// client/src/clientArea/types.ts - Answer, QuestionType, SpecFile, ClientQuestion, ClientProject
```
Styles for these are in `client/src/clientArea/client.css`, every class prefixed `ca-`.
