import { describe, expect, it } from 'vitest';
import { reportTools } from '../../reports/reports.js';
import { TRIAGE_VARIABLES, render, renderTaskPrompt, sessionContract, sessionPrompt, templateError, triagePrompt } from '../template.js';

describe('render', () => {
  it('replaces variables, with or without inner spaces, and does not re-scan values', () => {
    expect(render('Fix {{ticket.sourceKey}}: {{ ticket.title }}', { 'ticket.sourceKey': '15619', 'ticket.title': 'Uses {{report}}' })).toEqual({ text: 'Fix 15619: Uses {{report}}' });
  });

  it('fails on unknown variables and names each once', () => {
    expect(render('{{a}} {{b}} {{a}} {{known}}', { known: 'x' })).toEqual({ error: 'Unknown template variable: a, b.' });
  });
});

const TOOLS = reportTools();
/** The providers' paragraphs on how to ask, as Claude's and Codex's instructions give them. */
const ASK = "When you need the operator's answer or choice, or cannot continue without them, ask. Do not report or write a file for a question.";
const CODEX_ASK = 'Ask the operator only with the question report. Do not write a file for a question.';

describe('renderTaskPrompt, sessionPrompt and sessionContract', () => {
  it('fills the session ID in the template and in the report contract, which is not part of the prompt', () => {
    const task = renderTaskPrompt('Work on {{ticket.sourceKey}} as {{session.id}}.\n\n', { 'ticket.sourceKey': '7' });

    expect(task).toEqual({ text: 'Work on 7 as {{session.id}}.\n\n' });
    expect(sessionPrompt((task as { text: string }).text, 's-1')).toBe('Work on 7 as s-1.');

    expect(sessionContract('s-1', 'node "C:/h/server.js" report', ['link', 'approval', 'done', 'worktree', 'stage'], ASK, TOOLS)).toBe(
      [
        `Report to Switchboard with these commands:`,
        `- node "C:/h/server.js" report stage s-1 <headline>, when you start a new phase of the work between tool calls: it sets the headline of your state, which the list of work items shows.`,
        `  - The headline states the work now running or where it stands as an -ing or result phrase of about 40 characters at most with no ending punctuation, optionally after a step count, such as 2/5 fixing tests or ready for review.`,
        `- node "C:/h/server.js" report worktree s-1 <path>, when you create a worktree.`,
        `- node "C:/h/server.js" report done s-1, when the entire work item is done: every part of the task is complete, and this session has nothing left to do and can be retired.`,
        `- node "C:/h/server.js" report approval s-1 --prompt <prompt> --summary <text> --report <absolute path>, when the work is ready but posting or publishing it needs the operator's approval, then end your turn.`,
        `  - The prompt runs in a new session with no memory of this one, so it names what it acts on, such as /review-pr pr:123 publish.`,
        `  - The summary is one phrase of at most 8 words saying what Approve publishes, without counts.`,
        `  - The report is the file holding the text Approve publishes, such as a drafted comment; leave out --report when nothing is drafted.`,
        `- node "C:/h/server.js" report link s-1 --label <text> --target <url>, for each GitHub issue or pull request that tracks or delivers this work, such as one you create, but not a related, base or parent one.`,
        `- node "C:/h/server.js" report handled s-1 <ticket url> [--release <assignment key>], only when a skill directs it: register another ticket's current assignment as already handled before publishing it to the work queue; save the returned assignment key for an explicit release.`,
        ``,
        `When you need the operator's answer or choice, or cannot continue without them, ask. Do not report or write a file for a question.`,
      ].join('\n'),
    );
  });

  it('lists only the offered reports, and tells a session with neither done nor approval to end its turn', () => {
    expect(sessionContract('s-2', 'R', ['stage', 'link'], ASK, TOOLS)).toBe(
      [
        'Report to Switchboard with these commands:',
        '- R stage s-2 <headline>, when you start a new phase of the work between tool calls: it sets the headline of your state, which the list of work items shows.',
        '  - The headline states the work now running or where it stands as an -ing or result phrase of about 40 characters at most with no ending punctuation, optionally after a step count, such as 2/5 fixing tests or ready for review.',
        '- R link s-2 --label <text> --target <url>, for each GitHub issue or pull request that tracks or delivers this work, such as one you create, but not a related, base or parent one.',
        "- R handled s-2 <ticket url> [--release <assignment key>], only when a skill directs it: register another ticket's current assignment as already handled before publishing it to the work queue; save the returned assignment key for an explicit release.",
        '',
        'When the work is finished, end your turn; the operator reviews it.',
        '',
        "When you need the operator's answer or choice, or cannot continue without them, ask. Do not report or write a file for a question.",
      ].join('\n'),
    );

    const approval = sessionContract('s-3', 'R', ['stage', 'approval', 'link'], ASK, TOOLS);

    expect(approval).toContain('- R approval s-3 --prompt');
    expect(approval).not.toContain(' done ');
    expect(approval).not.toContain('worktree');
    expect(approval).not.toContain('end your turn; the operator reviews it');
  });

  it('offers a Codex session the question report in place of AskUserQuestion, because its background run cannot wait on the operator (mechanics M31)', () => {
    const codex = sessionContract('s-5', 'R', ['stage', 'done', 'question'], CODEX_ASK, TOOLS);

    expect(codex).toContain("- R question s-5 --text <question>, when you need the operator's answer or choice, or cannot continue without them; write the question and its choices as your final message too, then end your turn.");
    expect(codex.endsWith('Ask the operator only with the question report. Do not write a file for a question.')).toBe(true);
    expect(codex).not.toContain('AskUserQuestion');
    expect(sessionContract('s-5', 'R', ['stage', 'done'], ASK, TOOLS)).not.toContain('question s-5');
  });

  it('leaves out the paragraph on asking for a provider not registered', () => {
    expect(sessionContract('s-6', 'R', ['stage', 'done'], null, TOOLS)).toBe(
      [
        'Report to Switchboard with these commands:',
        '- R stage s-6 <headline>, when you start a new phase of the work between tool calls: it sets the headline of your state, which the list of work items shows.',
        '  - The headline states the work now running or where it stands as an -ing or result phrase of about 40 characters at most with no ending punctuation, optionally after a step count, such as 2/5 fixing tests or ready for review.',
        '- R done s-6, when the entire work item is done: every part of the task is complete, and this session has nothing left to do and can be retired.',
        "- R handled s-6 <ticket url> [--release <assignment key>], only when a skill directs it: register another ticket's current assignment as already handled before publishing it to the work queue; save the returned assignment key for an explicit release.",
      ].join('\n'),
    );
  });

  it('does not list the task report a session may send, so only the operator starts one (PRD R68)', () => {
    const contract = sessionContract('s-4', 'R', ['stage', 'link', 'task'], ASK, TOOLS);

    expect(contract.split('\n').filter((line) => line.startsWith('- R '))).toEqual([
      '- R stage s-4 <headline>, when you start a new phase of the work between tool calls: it sets the headline of your state, which the list of work items shows.',
      '- R link s-4 --label <text> --target <url>, for each GitHub issue or pull request that tracks or delivers this work, such as one you create, but not a related, base or parent one.',
      "- R handled s-4 <ticket url> [--release <assignment key>], only when a skill directs it: register another ticket's current assignment as already handled before publishing it to the work queue; save the returned assignment key for an explicit release.",
    ]);
    expect(contract).not.toContain('task');
  });
});

describe('templateError', () => {
  it('accepts the known variables and names each unknown one once', () => {
    expect(templateError('/init-worktree {{ ticket.sourceKey }} {{session.id}} {{report}}')).toBeNull();
    expect(templateError('{{triage.summary}}')).toBe('Unknown template variable: triage.summary.');
    expect(templateError('{{ticket.key}} {{ticket.key}} {{issue}} {{ticket.ref}}')).toBe('Unknown template variable: ticket.key, issue.');
  });

  it('allows only {{playbooks}} in classifier instructions', () => {
    expect(templateError('{{playbooks}}', TRIAGE_VARIABLES)).toBeNull();
    expect(templateError('{{playbooks}} {{ticket.title}}', TRIAGE_VARIABLES)).toBe('Unknown template variable: ticket.title.');
    expect(templateError('{{playbooks}}')).toBe('Unknown template variable: playbooks.');
  });
});

describe('triagePrompt', () => {
  const choices = [
    { name: 'support:defect', description: 'Something is broken.', focus: null },
    { name: 'support:how-to', description: 'A usage question.', focus: null },
  ];

  it('replaces {{playbooks}} with the choices and appends nothing', () => {
    expect(triagePrompt('Pick one of:\n{{ playbooks }}\nThen rate it.\n', choices)).toEqual({ text: 'Pick one of:\n- support:defect: Something is broken.\n- support:how-to: A usage question.\nThen rate it.\n' });
  });

  it('appends the choices when the instructions have no {{playbooks}}', () => {
    expect(triagePrompt('Classify it.\n\n', choices)).toEqual({ text: 'Classify it.\n\nChoose one playbook:\n- support:defect: Something is broken.\n- support:how-to: A usage question.' });
  });

  it('names the page of a playbook that sets one', () => {
    const paged = [
      { name: 'dev:review-pr', description: 'Review a pull request.', focus: 'pr' as const },
      { name: 'dev:qa-failure', description: 'Fix a QA failure.', focus: 'ticket' as const },
    ];

    expect(triagePrompt('{{playbooks}}', paged)).toEqual({ text: '- dev:review-pr: Review a pull request. (page: pull request)\n- dev:qa-failure: Fix a QA failure. (page: ticket)' });
  });

  it('fails on another variable, with or without {{playbooks}}', () => {
    expect(triagePrompt('{{playbooks}} {{ticket.title}}', choices)).toEqual({ error: 'Unknown template variable: ticket.title.' });
    expect(triagePrompt('{{ticket.title}}', choices)).toEqual({ error: 'Unknown template variable: ticket.title.' });
  });
});
