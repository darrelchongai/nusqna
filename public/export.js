// Lecturer's download of a whole module as an Excel workbook (.xlsx). Used by host.html and lecturer.html.
// The workbook is built in the browser with SheetJS from cdnjs; if that cannot load, a CSV file is saved instead.
(function () {
  const SHEETJS = 'https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js';
  const tz = { timeZone: 'Asia/Singapore' };
  const pad = n => String(n).padStart(2, '0');
  function sg(ms) { // "2026-12-01 18:42" in Singapore time, or '' when there is no time
    if (!ms) return '';
    const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { ...tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
      .formatToParts(new Date(ms)).map(x => [x.type, x.value]));
    return p.year + '-' + p.month + '-' + p.day + ' ' + p.hour + ':' + p.minute;
  }
  const sgDate = ms => sg(ms).slice(0, 10);
  const yn = v => (v ? 'Yes' : 'No');

  function loadSheetJS() {
    if (window.XLSX) return Promise.resolve(true);
    return new Promise(done => {
      const s = document.createElement('script');
      s.src = SHEETJS; s.onload = () => done(!!window.XLSX); s.onerror = () => done(false);
      document.head.append(s);
    });
  }

  function build(d) {
    const weekOf = new Map(d.lectures.map(l => [l.n, l]));
    const header = ['Week', 'Lecture date', 'Posted (Singapore time)', 'Student name', 'Question', 'Status', 'Votes', 'Answered', 'Answer', 'Answered at (Singapore time)',
      'Noted by students', 'Asked in class (student)', 'Confirmed by lecturer', 'Edited', 'Earlier wording', 'Follow-up to', 'Why flagged'];
    const rows = d.questions.map(q => {
      const l = weekOf.get(q.week);
      return [l ? l.label : 'Week ' + q.week, l ? sgDate(l.startAt || l.startedAt) : '', sg(q.createdAt), q.name, q.text, q.status, q.votes, yn(q.answered), q.answer, sg(q.answeredAt),
        q.noted, yn(q.handUp), q.handUp ? yn(q.handUpOk) : '', yn(q.edited), q.earlierWording, q.followUpTo, q.flagReason];
    });
    const summary = [
      ['Module', d.title], ['Session code', d.code], ['Exported (Singapore time)', sg(d.exportedAt)], ['Total questions', d.questions.length], [],
      ['Week', 'Lecture date', 'Start time', 'Length (min)', 'Questions', 'Published', 'Answered', 'Asked in class', 'Confirmed by lecturer'],
    ];
    for (const l of d.lectures) {
      const qs = d.questions.filter(q => q.week === l.n);
      summary.push([l.label, sgDate(l.startAt || l.startedAt), l.startAt ? sg(l.startAt).slice(11) : '', l.durationMin || '', qs.length,
        qs.filter(q => q.status === 'Published').length, qs.filter(q => q.answered).length, qs.filter(q => q.handUp).length, qs.filter(q => q.handUpOk).length]);
    }
    return { header, rows, summary };
  }

  function csv(aoa) {
    return aoa.map(r => r.map(c => '"' + String(c === undefined || c === null ? '' : c).replace(/"/g, '""') + '"').join(',')).join('\r\n');
  }
  function save(blob, name) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = name; document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }

  // Resolves to a short status message for the page to show.
  window.downloadModuleExcel = async function (code, key) {
    const r = await fetch('/api/sessions/' + encodeURIComponent(code) + '/export?key=' + encodeURIComponent(key), { cache: 'no-store' });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(d.error || 'Could not get the questions.');
    const { header, rows, summary } = build(d);
    const base = 'QnA-' + (d.title || 'module').replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) + '-' + d.code + '-' + sgDate(d.exportedAt);
    if (await loadSheetJS()) {
      const wb = XLSX.utils.book_new();
      const ws = XLSX.utils.aoa_to_sheet([header, ...rows]);
      ws['!cols'] = [10, 13, 18, 24, 60, 18, 7, 9, 60, 18, 10, 12, 12, 7, 40, 40, 16].map(wch => ({ wch }));
      ws['!freeze'] = { xSplit: 0, ySplit: 1 };
      const ss = XLSX.utils.aoa_to_sheet(summary);
      ss['!cols'] = [26, 14, 12, 12, 10, 10, 10, 13, 20].map(wch => ({ wch }));
      XLSX.utils.book_append_sheet(wb, ws, 'Questions');
      XLSX.utils.book_append_sheet(wb, ss, 'Summary');
      XLSX.writeFile(wb, base + '.xlsx');
      return 'Downloaded ' + rows.length + ' question' + (rows.length === 1 ? '' : 's') + ' as Excel.';
    }
    save(new Blob(['﻿' + csv([header, ...rows])], { type: 'text/csv;charset=utf-8' }), base + '.csv');
    return 'Excel tools could not load, so a CSV file was saved instead (Excel opens it too).';
  };
})();
