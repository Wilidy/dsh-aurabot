import * as React from 'react';
import type { JSX, ReactNode } from 'react';

export function Certificate({
  heading, name, line, date, code, brand, cover, lead, course, dateLabel, codeLabel, className,
}: {
  heading: ReactNode;
  name: ReactNode;
  line: ReactNode;
  date: ReactNode;
  code: ReactNode;
  brand: ReactNode;
  cover?: { src: string; srcSet?: string; alt: string };
  lead?: ReactNode;
  course?: { title: ReactNode; detail?: ReactNode };
  dateLabel?: ReactNode;
  codeLabel?: ReactNode;
  className?: string;
}): JSX.Element {
  return (
    <div className={['crt', className ?? ''].filter(Boolean).join(' ')}>
      {cover ? <img className="crt-glow" src={cover.src} alt="" aria-hidden="true" /> : null}
      <div className="crt-top">
        <div className="crt-brand">{brand}</div>
        <p className="crt-heading">{heading}</p>
      </div>
      <div className="crt-main" data-cover={cover ? '' : undefined}>
        <div className="crt-core">
          {lead != null ? <p className="crt-lead">{lead}</p> : null}
          <p className="crt-name"><span className="crt-mark">{name}</span></p>
          <p className="crt-line">{line}</p>
        </div>
        {cover ? <img className="crt-cover" src={cover.src} srcSet={cover.srcSet} sizes="(max-width: 600px) 60vw, 340px" alt={cover.alt} /> : null}
      </div>
      <div className="crt-foot">
        <div className="crt-course">
          {course ? (
            <span className="crt-course-text">
              <span className="crt-course-title">{course.title}</span>
              {course.detail != null ? <span className="crt-course-detail">{course.detail}</span> : null}
            </span>
          ) : null}
        </div>
        <div className="crt-meta">
          <span className="crt-fact">
            {dateLabel != null ? <span className="crt-caption">{dateLabel}</span> : null}
            <span className="crt-date">{date}</span>
          </span>
          <span className="crt-fact">
            {codeLabel != null ? <span className="crt-caption">{codeLabel}</span> : null}
            <bdi className="crt-code" dir="ltr">{code}</bdi>
          </span>
        </div>
      </div>
    </div>
  );
}
