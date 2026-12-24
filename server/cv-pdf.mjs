import PDFDocument from 'pdfkit';
import { HttpError } from './errors.mjs';

const PAGE = { size: 'A4', margins: { top: 42, right: 46, bottom: 42, left: 46 } };

function text(value, max = 5000) {
  return String(value ?? '')
    .replace(/&#x[0-9a-f]+;|&#\d+;|&nbsp;/gi, ' ')
    .replace(/[\u2010-\u2015\u2212]/g, '-')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '')
    .replace(/\s+/g, ' ').trim().slice(0, max);
}

function paragraphsText(value, max = 2500) {
  return String(value ?? '')
    .replace(/&#x[0-9a-f]+;|&#\d+;|&nbsp;/gi, ' ')
    .replace(/[\u2010-\u2015\u2212]/g, '-')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '')
    .split(/\r?\n\s*\r?\n+/)
    .map(p => p.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .join('\n\n')
    .slice(0, max);
}

function strings(values, limit = 100) { return Array.isArray(values) ? values.slice(0, limit).map(value => text(value, 300)).filter(Boolean) : []; }

export function sanitizeCv(input) {
  const identity = input?.identity || {};
  return {
    identity: {
      name: text(identity.name, 100), title: text(identity.title, 120), phones: strings(identity.phones, 4),
      email: text(identity.email, 160), linkedin: text(identity.linkedin, 200), citizenship: text(identity.citizenship, 120)
    },
    professionalSummary: paragraphsText(input?.professionalSummary, 2500),
    skillGroups: (Array.isArray(input?.skillGroups) ? input.skillGroups : []).slice(0, 12).map(group => ({
      label: text(group?.label, 80), skills: strings(group?.skills, 40)
    })).filter(group => group.label && group.skills.length),
    experiences: (Array.isArray(input?.experiences) ? input.experiences : []).slice(0, 12).map(exp => ({
      role: text(exp?.role, 140), company: text(exp?.company, 140), location: text(exp?.location, 100), dates: text(exp?.dates, 60),
      intro: text(exp?.intro, 1000), bullets: (Array.isArray(exp?.bullets) ? exp.bullets : []).slice(0, 6).map(item => text(item?.text ?? item, 1000)).filter(Boolean),
      tech: strings(exp?.tech, 50)
    })).filter(exp => exp.role && exp.company),
    projects: (Array.isArray(input?.projects) ? input.projects : []).slice(0, 6).map(project => ({
      name: text(project?.name, 140),
      type: project?.type === 'professional' ? 'professional' : 'personal',
      dates: text(project?.dates, 60),
      summary: text(project?.summary, 800),
      tech: strings(project?.tech, 25)
    })).filter(project => project.name && project.summary),
    education: (Array.isArray(input?.education) ? input.education : []).slice(0, 8).map(item => ({
      course: text(item?.course, 160), institution: text(item?.institution, 220), dates: text(item?.dates, 60), note: text(item?.note, 300)
    })).filter(item => item.course && item.institution)
  };
}

function createWriter(doc) {
  const width = doc.page.width - PAGE.margins.left - PAGE.margins.right;
  const bottom = () => doc.page.height - PAGE.margins.bottom - 16;
  const page = () => { doc.addPage(PAGE); };
  const ensure = height => { if (doc.y + height > bottom()) page(); };
  const section = title => {
    ensure(26);
    doc.x = PAGE.margins.left;
    const titleY = doc.y + 4;
    doc.font('Helvetica-Bold').fontSize(11.2).fillColor('#222').text(title, PAGE.margins.left, titleY, { lineBreak: false });
    const lineY = titleY + 13;
    doc.moveTo(PAGE.margins.left, lineY).lineTo(doc.page.width - PAGE.margins.right, lineY).lineWidth(0.5).strokeColor('#888').dash(1, { space: 1.5 }).stroke().undash();
    doc.x = PAGE.margins.left; doc.y = lineY + 5;
  };
  const paragraph = (value, options = {}) => {
    doc.x = PAGE.margins.left;
    const font = options.bold ? 'Helvetica-Bold' : options.italic ? 'Helvetica-Oblique' : 'Helvetica';
    doc.font(font).fontSize(options.size || 9.55).fillColor(options.color || '#303030')
      .text(text(value), PAGE.margins.left, doc.y, { width, lineGap: options.lineGap ?? 0.7, align: options.align || 'left' });
  };
  return { width, bottom, page, ensure, section, paragraph };
}

function experienceHeight(doc, exp, width) {
  let height = 19;
  doc.font('Helvetica').fontSize(9.35);
  height += doc.heightOfString(`${exp.company}${exp.location ? ` | ${exp.location}` : ''}`, { width });
  height += doc.heightOfString(exp.intro, { width, lineGap: 0.8 }) + 3;
  for (const bullet of exp.bullets) height += doc.heightOfString(`- ${bullet}`, { width: width - 10, lineGap: 0.75 }) + 1.2;
  if (exp.tech.length) height += doc.heightOfString(`Tech: ${exp.tech.join(', ')}.`, { width, lineGap: 0.55 }) + 6;
  return height;
}

function drawExperience(doc, writer, exp) {
  const estimated = experienceHeight(doc, exp, writer.width);
  writer.ensure(Math.min(estimated, writer.bottom() - PAGE.margins.top));
  const y = doc.y;
  doc.font('Helvetica-Bold').fontSize(10.05).fillColor('#252525').text(exp.role, PAGE.margins.left, y, { width: writer.width - 115, lineBreak: false });
  doc.text(exp.dates, PAGE.margins.left + writer.width - 112, y, { width: 112, align: 'right', lineBreak: false });
  doc.x = PAGE.margins.left; doc.y = y + 12;
  writer.paragraph(`${exp.company}${exp.location ? ` | ${exp.location}` : ''}`, { size: 8.95, color: '#666' });
  writer.paragraph(exp.intro, { size: 9.35, align: 'justify', lineGap: 0.8 });
  for (const bullet of exp.bullets) {
    writer.ensure(18);
    doc.font('Helvetica').fontSize(9.3).fillColor('#303030').text(`- ${bullet}`, PAGE.margins.left + 4, doc.y, { width: writer.width - 4, lineGap: 0.75, align: 'justify' });
    doc.x = PAGE.margins.left;
  }
  if (exp.tech.length) {
    writer.ensure(16);
    doc.x = PAGE.margins.left;
    doc.font('Helvetica-Bold').fontSize(8.95).text('Tech: ', PAGE.margins.left, doc.y, { continued: true, width: writer.width })
      .font('Helvetica').text(`${exp.tech.join(', ')}. `, { width: writer.width, lineGap: 0.55 });
  }
  doc.moveDown(0.45);
}

export function createCvPdf(input) {
  const cv = sanitizeCv(input);
  if (!cv.identity.name || !cv.identity.title || !cv.experiences.length) throw new HttpError(422, 'incomplete_cv', 'CV incompleto para exportação.');
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ ...PAGE, bufferPages: true, info: { Title: `${cv.identity.name} - ${cv.identity.title}`, Author: cv.identity.name, Subject: 'ATS-ready curriculum vitae' } });
    const chunks = [];
    doc.on('data', chunk => chunks.push(chunk)); doc.on('error', reject); doc.on('end', () => resolve(Buffer.concat(chunks)));
    const writer = createWriter(doc);

    const top = doc.y;
    doc.font('Helvetica-Bold').fontSize(24).fillColor('#202020').text(cv.identity.name, PAGE.margins.left, top, { width: writer.width * 0.58 });
    doc.font('Helvetica').fontSize(12.3).text(cv.identity.title, PAGE.margins.left, doc.y + 2, { width: writer.width * 0.62 });
    const leftBottom = doc.y;
    const contact = [...cv.identity.phones, cv.identity.email, cv.identity.linkedin, cv.identity.citizenship].filter(Boolean).join('\n');
    doc.font('Helvetica').fontSize(8.4).fillColor('#303030').text(contact, PAGE.margins.left + writer.width * 0.58, top, { width: writer.width * 0.42, align: 'right', lineGap: 1 });
    const rightBottom = doc.y;
    doc.x = PAGE.margins.left; doc.y = Math.max(leftBottom, rightBottom, top + 52) + 10;

    writer.section('PROFESSIONAL SUMMARY');
    const summaryParagraphs = cv.professionalSummary.split(/\n\n+/).filter(Boolean);
    for (let i = 0; i < summaryParagraphs.length; i++) {
      writer.paragraph(summaryParagraphs[i], { size: 9.7, align: 'justify', lineGap: 0.85 });
      if (i < summaryParagraphs.length - 1) doc.moveDown(0.3);
    }
    writer.section('CORE SKILLS');
    for (const group of cv.skillGroups) {
      writer.ensure(14);
      doc.x = PAGE.margins.left;
      doc.font('Helvetica-Bold').fontSize(9.25).fillColor('#303030').text(`${group.label}: `, PAGE.margins.left, doc.y, { continued: true, width: writer.width })
        .font('Helvetica').text(`${group.skills.join(', ')}. `, { width: writer.width, lineGap: 0.55 });
      doc.moveDown(0.1);
    }
    writer.section('PROFESSIONAL EXPERIENCE');
    for (let index = 0; index < cv.experiences.length; index++) {
      const exp = cv.experiences[index];
      if (index === 2) {
        writer.page();
        writer.section('PROFESSIONAL EXPERIENCE - CONTINUED');
      }
      const estimated = experienceHeight(doc, exp, writer.width);
      if (doc.y + estimated > writer.bottom()) {
        writer.page();
        writer.section('PROFESSIONAL EXPERIENCE - CONTINUED');
      }
      drawExperience(doc, writer, exp);
    }

    if (cv.projects.length) {
      writer.section('SELECTED PROJECTS');
      for (const project of cv.projects) {
        writer.ensure(38);
        const y = doc.y;
        const label = project.type === 'personal' ? `${project.name} (Personal Project)` : project.name;
        const dateWidth = 112;
        doc.font('Helvetica-Bold').fontSize(9.5).fillColor('#252525').text(label, PAGE.margins.left, y, { width: writer.width - dateWidth - 8, lineBreak: false });
        if (project.dates) doc.text(project.dates, PAGE.margins.left + writer.width - dateWidth, y, { width: dateWidth, align: 'right', lineBreak: false });
        doc.x = PAGE.margins.left; doc.y = y + 12;
        writer.paragraph(project.summary, { size: 9.15, align: 'justify', lineGap: 0.75 });
        if (project.tech.length) {
          doc.font('Helvetica-Bold').fontSize(8.75).fillColor('#303030').text('Tech: ', PAGE.margins.left, doc.y, { continued: true, width: writer.width })
            .font('Helvetica').text(`${project.tech.join(', ')}. `, { width: writer.width, lineGap: 0.55 });
        }
        doc.moveDown(0.35);
      }
    }

    writer.section('EDUCATION');
    for (const item of cv.education) {
      writer.ensure(item.note ? 42 : 31);
      const y = doc.y;
      const dateWidth = 116;
      doc.font('Helvetica-Bold').fontSize(9).fillColor('#303030').text(item.course, PAGE.margins.left, y, { width: writer.width - dateWidth - 8, lineBreak: false });
      doc.text(item.dates, PAGE.margins.left + writer.width - dateWidth, y, { width: dateWidth, align: 'right', lineBreak: false });
      doc.x = PAGE.margins.left; doc.y = y + 11;
      writer.paragraph(item.institution, { size: 8.45, color: '#666' });
      if (item.note) writer.paragraph(item.note, { size: 8.2, color: '#777', italic: true });
      doc.moveDown(item.note ? 0.55 : 0.4);
    }

    const range = doc.bufferedPageRange();
    for (let i = 0; i < range.count; i++) {
      doc.switchToPage(i);
      doc.page.margins.bottom = 0;
      doc.font('Helvetica').fontSize(7.5).fillColor('#777').text(`Page ${i + 1} / ${range.count}`, PAGE.margins.left, doc.page.height - 25, { width: writer.width, height: 10, align: 'right', lineBreak: false });
    }
    doc.end();
  });
}
