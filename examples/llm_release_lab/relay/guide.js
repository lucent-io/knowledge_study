(() => {
  'use strict';
  const root = document.getElementById('lesson');
  if (!root) return;
  const data = window.RELAY_DATA;
  const requests = Object.fromEntries(data.requests.map(r => [r.id, r]));
  const baseline = requests.baseline, published = requests.published, fault = requests['fault-B'];
  const fmt = x => Number(x.toFixed(6)).toString().replace('-', '−');
  const pair = v => '[' + v.map(fmt).join(', ') + ']';
  const safe = str => String(str).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const board = (...items) => '<div class="g-board">' + items.map(([label, val]) =>
    '<div class="g-cell"><span class="g-label">'+safe(label)+'</span><strong class="g-value">'+safe(val)+'</strong></div>').join('') + '</div>';
  const note = t => '<p class="g-note">'+t+'</p>';
  const labels = ['看单子', '学做题', '交接', '考试', '接单', '改派', '收尾'];
  let page = 0, sample = 0;
  let answers = {}, codeRan = false;
  const quiz = (key, question, options, correct, reasons) => {
    const chosen = answers[key];
    return '<div class="g-quiz"><p><strong>'+question+'</strong></p><div class="g-choices">'+options.map((o,i) =>
      '<button type="button" class="g-btn'+(chosen===i?' g-picked':'')+'" data-action="answer" data-key="'+key+'" data-option="'+i+'" aria-pressed="'+(chosen===i)+'">'+o+'</button>').join('')+
      '</div><div class="g-feedback" role="status">'+(chosen===undefined?'':'<p class="g-result"><strong>'+(chosen===correct?'对。':'再看一下。')+'</strong>'+reasons[chosen]+'</p>')+'</div></div>';
  };
  // Runnable miniature of the binding rule, not a training or serving implementation.
  function dispatchExample() {
    let counter = "B";
    const oldTicket = counter;  // 旧单已经被 B 接走
    counter = "A";              // 换的是给新单看的牌子
    const newTicket = counter;  // 新单现在由 A 接
    return {旧单: oldTicket, 新单: newTicket};
  }
  const expected = [baseline.x[0]*2, baseline.x[1]];
  const lesson = [
    () => ['这张单子应该填什么？',
      '想象你在柜台核对数字。每张单子只有左右两格。规则只有一句：左边乘二，右边照抄。',
      board(['左边收到',fmt(baseline.x[0])],['右边收到',fmt(baseline.x[1])])+
      quiz('rule','你会交回哪一张？',['[1, −0.25]','[1, −0.5]','[0.5, −0.25]'],0,[
        '0.5 的两倍是 1；右边还是 −0.25。这就是我们希望程序学会的事。',
        '左边算对了，但右边不需要乘二。应该交回 [1, −0.25]。',
        '右边对了，左边少算了一步：0.5 × 2 = 1。应该交回 [1, −0.25]。'])],
    () => ['旧版只会照抄，怎样教出新版？',
      '把原来接单的程序叫 A。它把两格都照抄。我们保留 A，另外教一个新版 B。',
      board(['同一张单',pair(baseline.x)],['旧版 A 交回',pair(baseline.y)],['希望得到',pair(expected)])+
      note('练习时，每道题都有参考答案。程序先算，再看自己差多少，根据差距微调内部的数字，然后再算。这次用了 4 道练习题，共调整 30 次。这就是<strong>训练</strong>。上面这张单用于说明 A 哪里做错，不代表它就是练习题。')],
    () => ['新版学完了，接单的程序怎么拿到它？',
      '练习结束时，有两类东西：一类决定「怎么算」，另一类记录「下次从哪里继续练」。接单只需要前一类。',
      board(['练习程序交出','只装计算所需的文件'],['新接单程序','重新打开这些文件'])+
      note('把学到的数字写进文件，叫<strong>导出</strong>；另起一个程序从文件把它们读回来，叫<strong>加载</strong>。为什么另起程序？这样才知道它靠交来的文件也能工作，而不只是碰巧还记着练习时的结果。')+
      note('交接后用另一张单试一次：[1.5, 0.25] 应该回 [3, 0.25]，实际约为 [3.000475, 0.25]。这说明它能接一道题，还不能说明它能上线。')],
    () => {
      const cases = ['e1','e3'].map(id=>data.evalRows.find(r=>r.id===id));
      const row = cases[sample];
      const counts = [data.evalRows.filter(r=>r.aPass).length, data.evalRows.filter(r=>r.bPass).length];
      return ['先拿没练过的题考它',
        '同样 6 道新题，让 A 和 B 分别做。每道题两格都不能比参考答案差超过 0.02，才算这道过关。',
        board(['旧版 A',counts[0]+' / 6 通过'],['新版 B',counts[1]+' / 6 通过'])+
        '<div class="g-choices" aria-label="选择一道真实考题">'+['看需要翻倍的题','看左边为零的题'].map((t,i)=>'<button type="button" class="g-btn'+(i===sample?' g-picked':'')+'" data-probe="'+i+'" aria-pressed="'+(i===sample)+'">'+t+'</button>').join('')+'</div>'+
        '<p class="g-result" aria-live="polite">题目 '+pair(row.input)+'，参考答案 '+pair(row.expected)+'。'+(sample===0?'A 照抄，第一格差 1.25；B 只差约 0.000396，过关。':'零的两倍还是零，照抄也恰好正确，所以 A 并非一道都没过。')+'</p>'+
        note('B 六题都过，而且比 A 多过题，才允许接这次本机实验的请求。这个考试只看答得准不准，没有考答得快不快。')];
    },
    () => ['现在把同一张单子再递一次',
      '原来门口的牌子指向 A，现在改成 B。来的人不用指定找谁，照常递单即可。这是本机实验里的「上线」。',
      board(['单子没变',pair(published.x)],['换牌前 · A',pair(baseline.y)],['换牌后 · B','≈ '+pair(published.y)])+
      note('左边从 0.5 变成约 1，右边仍是 −0.25。B 的答案不是恰好等于 1，而是在允许的误差内。这里看的是请求实际由谁处理、回了什么，而不只是牌子上写着谁。')],
    () => ['答案对了，为什么还把新单改回 A？',
      '这次故意让 B 的一单多等 160 毫秒。答案依然在误差内，但平台事先定了另一条规则：这次演练超过 100 毫秒就切回。',
      board(['允许等待','100 毫秒'],['实际等了',fault.ms.toFixed(3)+' 毫秒'],['接下来新单交给','旧版 A'])+
      note('改派叫<strong>回滚</strong>：停止把新请求给出问题的新版。它不是把 B 的训练倒着做一遍，也不会让 A 忽然学会翻倍。这个例子回到的是旧行为。')],
    () => {
      const key = 'handoff', answered = answers[key] !== undefined;
      const qa = quiz(key,'牌子改回 A 时，B 手里已经有一张还没办完的单子。下一张新单和那张旧单，分别归谁？',
        ['新单 A，旧单 B','新单 A，旧单也改给 A'],0,[
          '改牌子只影响之后进来的单子。旧单仍由接下它的 B 完成。',
          '旧单已经交给 B，改牌子并不会把它移到 A。只有新来的单子归 A。']);
      return ['可以马上关掉 B 吗？',
        '柜台可以不再接新单，但不能把手里还没办完的单子扔掉。',
        board(['门口牌子','新单给 A'],['B 手里','1 张还没办完'])+qa+
        (answered?'<p class="g-note">真实记录：新请求由 <strong>'+requests['after-switch'].version+'</strong> 返回；旧请求由 <strong>'+requests['old-B'].version+'</strong> 返回。旧单完成，B 手里从 1 张变成 0 张，才卸载 B。等待旧单办完叫<strong>排空</strong>。</p>'+
          note('对照你做的研发平台：版本接流和排空是熟悉的部分。发布模型还要多问一句：要上线的这份文件，是刚才用新题考过、成绩合格的那一份吗？')+
          '<details class="g-code"><summary>把刚才的动作写成几行代码</summary><p>牌子是 counter，单子一接下就记住自己的柜台。这里演示归属，不运行模型。</p><pre><code>'+safe(dispatchExample.toString())+'</code></pre><button type="button" class="g-btn" data-action="run">运行这段小例子</button><output class="g-result" aria-live="polite">'+(codeRan?safe(JSON.stringify(dispatchExample())):'')+'</output></details>':'')];
    }
  ];
  function render(moveFocus=false) {
    const [title, intro, body] = lesson[page]();
    root.innerHTML = '<article class="g-stage"><div class="g-kicker">第 '+(page+1)+' 步 / 共 '+lesson.length+' 步 · '+labels[page]+'</div>'+
      '<div class="g-progress" aria-hidden="true">'+labels.map((_,i)=>'<span class="'+(i<=page?'is-on':'')+'"></span>').join('')+'</div>'+
      '<h2 tabindex="-1">'+title+'</h2><p class="g-lead">'+intro+'</p>'+body+
      '<div class="g-controls"><button type="button" class="g-btn" data-action="prev" '+(page===0?'disabled':'')+'>上一步</button>'+
      (page<lesson.length-1?'<button type="button" class="g-btn g-main" data-action="next">下一步：'+labels[page+1]+'</button>':'<button type="button" class="g-btn g-main" data-action="reset">从头再走一遍</button>')+
      (page>0&&page<lesson.length-1?'<button type="button" class="g-btn g-reset" data-action="reset">重新开始</button>':'')+'</div></article>';
    if (moveFocus) root.querySelector('h2').focus({preventScroll:true});
  }
  root.addEventListener('click', e => {
    const b=e.target.closest('button'); if(!b||!root.contains(b)||b.disabled) return;
    if(b.hasAttribute('data-probe')){sample=Number(b.dataset.probe);render();root.querySelector('[data-probe="'+sample+'"]').focus({preventScroll:true});return;}
    switch(b.dataset.action){
    case 'next': page=Math.min(lesson.length-1,page+1);render(true);break;
    case 'prev': page=Math.max(0,page-1);render(true);break;
    case 'reset': page=0;sample=0;answers={};codeRan=false;render(true);break;
    case 'answer': {const key=b.dataset.key, i=Number(b.dataset.option);answers[key]=i;render();root.querySelector('[data-key="'+key+'"][data-option="'+i+'"]').focus({preventScroll:true});break;}
    case 'run': codeRan=true;root.querySelector('output').textContent=JSON.stringify(dispatchExample());break;
    }
  });
  render();
})();
