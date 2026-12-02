/**
 * ほいくAI — AIに相談（続けてやり取りできるチャット）
 */
var Consult = (function () {

  /**
   * 相談の決まった指示。決まった文は Ai.trusted で包む（名前の置き換えをしない）。園・クラスの名前は包まない
   * （置き換えの対象だが、Mask.stoplist で守られるのでそのまま届く）
   */
  function system(ctx, fac, cls) {
    var T = Ai.trusted;
    var base = [
      T('あなたは、保育園・認定こども園で働く人の相談にのる、経験豊富な保育の先輩（園長経験者）です。'),
      T('相談者は「' + ctx.roleLabel + '」です。') + (fac && fac.name ? T('園：') + fac.name + (fac.kind ? '（' + fac.kind + '）' : '') + '。' : '') +
        (cls ? T('担当：') + cls.name + (cls.age ? '（' + cls.age + '）' : '') + '。' : ''),
      T([
        '答え方：',
        '・最初に結論や、すぐ使える具体例を示す。声かけの例は「」で、いくつか挙げる。',
        '・そのあと、理由や子どもの気持ち・発達（年齢）の見方を短く添える。保育所保育指針などの考え方に沿う。',
        '・見出しや「・」の箇条書きで読みやすく。全体で600字程度までにまとめる。',
        '・情報が足りないときは、答えたうえで、確認したいこと（年齢・状況など）を1〜2個たずねる。',
        '・医療や発達の診断はしない。けが・体調の急変・虐待の疑い・重大な事故は、園長への報告や、医療機関・自治体などへの相談をすすめる。',
        '・相談者を責めず、ねぎらう気持ちで答える。',
        '・[子ども1] [職員1] のような記号は名前の置き換えです。そのまま使ってください。'
      ].join('\n'))
    ];
    if (ctx.role === 'leader') base.push(T('・主任の立場の相談では、職員の育成やチームでの共有のしかたにもふれる。'));
    if (ctx.role === 'director' || ctx.role === 'hq' || ctx.role === 'admin') {
      base.push(T('・園長・経営層の相談では、運営、職員の採用・定着、保護者対応、安全管理、運営指導（監査）への備えなどの視点で答える。'));
      base.push(T('・制度や法令は変わることがあるので、最新の情報は自治体や国の公式情報で確認するよう添える。'));
    }
    return base.join('\n');
  }

  function list(p, ctx) {
    return Db.all('threads').filter(function (t) { return t.email === ctx.email && !t.deleted; })
      .sort(function (a, b) { return a.updatedAt < b.updatedAt ? 1 : -1; })
      .slice(0, 100)
      .map(function (t) { return { id: t.id, title: t.title, count: t.count, updatedAt: t.updatedAt, createdAt: t.createdAt }; });
  }

  function messagesOf(threadId) {
    return Db.whereEquals('messages', 'threadId', threadId)
      .sort(function (a, b) { return a.at < b.at ? -1 : (a.at > b.at ? 1 : (a._row - b._row)); })
      .map(function (m) { return { id: m.id, role: m.role === 'AI' || m.role === 'assistant' ? 'assistant' : 'user', content: m.content, at: m.at }; });
  }

  function getThread(id, ctx) {
    var t = Db.get('threads', id);
    // ほかの人の相談は、ないときと同じ答え方にする（IDで探られないように。WS-B）
    if (!t || t.deleted || t.email !== ctx.email) throw new AppError('相談が見つかりません。', 'NOT_FOUND');
    return t;
  }

  function get(p, ctx) {
    var t = getThread(p.id, ctx);
    return { id: t.id, title: t.title, messages: messagesOf(t.id) };
  }

  function send(p, ctx) {
    var text = U.str(p.text).trim();
    if (!text) throw new AppError('相談したいことを入力してください。');
    var facilityId = p.facilityId && ctx.facilities.indexOf(p.facilityId) >= 0 ? p.facilityId : ctx.facilityId;
    var t = p.threadId ? getThread(p.threadId, ctx) : null;
    var now = U.now();
    var history = t ? messagesOf(t.id) : [];
    if (!t) {
      t = { id: U.id('C'), facilityId: facilityId || '本部', email: ctx.email, name: ctx.name, title: U.truncate(text.replace(/\s+/g, ' '), 30), count: 0, createdAt: now, updatedAt: now, deleted: false };
      Db.insert('threads', t);
    }
    var fac = facilityId ? Db.get('facilities', facilityId) : null;
    var cls = ctx.classIds.length ? Db.all('classes').filter(function (c) { return c.id === ctx.classIds[0]; })[0] : null;
    var messages = [{ role: 'system', content: system(ctx, fac, cls) }];
    var recent = history.slice(-16);
    var budget = 0;
    for (var i = recent.length - 1; i >= 0; i--) {
      budget += recent[i].content.length;
      if (budget > 16000) { recent = recent.slice(i + 1); break; }
    }
    // 前のやり取り（AIの答えには、戻した名前が入っている）も、今回の相談も、Ai.chat の中で1つの mask で置き換える
    recent.forEach(function (m) { messages.push({ role: m.role, content: m.content }); });
    var userContent = text;
    if (p.attachText) userContent += '\n\n【参考にしてほしい資料】\n' + U.truncate(p.attachText, 12000);
    messages.push({ role: 'user', content: userContent });
    // 相談は1つの記録に結びつかないので、その人が扱える園の名前すべて（なければ利用中のすべての園）を置き換える（spec 1.3）
    var scope = Mask.scope(ctx, facilityId);

    var userMsg = { id: U.id('M'), threadId: t.id, at: now, role: '相談者', content: userContent };
    Db.insert('messages', userMsg);
    var res;
    try {
      res = Ai.chat(messages, { feature: 'consult', send: { mask: Mask.build(scope), facilityIds: scope } });
    } catch (e) {
      Logs.ai(ctx, { feature: 'AIに相談', facilityId: t.facilityId, instruction: text, input: userContent, err: e, refId: t.id });
      Db.update('threads', t.id, { count: (Number(t.count) || 0) + 1, updatedAt: U.now() });
      throw e;
    }
    var answer = res.text.trim();
    var aiMsg = { id: U.id('M'), threadId: t.id, at: U.now(), role: 'AI', content: answer };
    Db.insert('messages', aiMsg);
    Db.update('threads', t.id, { count: (Number(t.count) || 0) + 2, updatedAt: aiMsg.at });
    Logs.ai(ctx, {
      feature: 'AIに相談', facilityId: t.facilityId, instruction: text, input: userContent, output: answer,
      res: res, refId: t.id
    });
    return {
      threadId: t.id, title: t.title, maskOn: res.sent.maskOn, tokensLeft: !!res.tokensLeft,
      messages: [
        { id: userMsg.id, role: 'user', content: userMsg.content, at: userMsg.at },
        { id: aiMsg.id, role: 'assistant', content: answer, at: aiMsg.at }
      ]
    };
  }

  function rename(p, ctx) {
    var t = getThread(p.id, ctx);
    var title = U.truncate(U.str(p.title).trim(), 60) || t.title;
    Db.update('threads', t.id, { title: title });
    History.add(ctx, 'threads', t.id, t.facilityId, '名前の変更', { title: t.title }, { title: title }, ['title']);
    return true;
  }

  function remove(p, ctx) {
    var t = getThread(p.id, ctx);
    Db.update('threads', t.id, { deleted: true });
    History.add(ctx, 'threads', t.id, t.facilityId, '削除', { deleted: false }, { deleted: true }, ['deleted']);
    Logs.op(ctx, '相談を削除', t.id, t.title, t.facilityId);
    return true;
  }

  function undelete(p, ctx) {
    var t = Db.get('threads', p.id);
    if (!t || t.email !== ctx.email) throw new AppError('相談が見つかりません。', 'NOT_FOUND');
    Db.update('threads', t.id, { deleted: false });
    History.add(ctx, 'threads', t.id, t.facilityId, '復元', { deleted: true }, { deleted: false }, ['deleted']);
    Logs.op(ctx, '削除した相談を復元', t.id, t.title, t.facilityId);
    return true;
  }

  return { list: list, get: get, send: send, rename: rename, remove: remove, undelete: undelete };
})();

var GS_V_Consult = '6.0.0';
