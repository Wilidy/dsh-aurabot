export * from './ui/index.ts'
import approvalCss from './styles/approval.css'
import bellCss from './styles/bell.css'
import blurswapCss from './styles/blurswap.css'
import bookCardCss from './styles/book-card.css'
import bookCss from './styles/book.css'
import breadcrumbCss from './styles/breadcrumb.css'
import breakdownCss from './styles/breakdown.css'
import cardsCss from './styles/cards.css'
import certificateCss from './styles/certificate.css'
import changeCss from './styles/change.css'
import chatCss from './styles/chat.css'
import choicecardsCss from './styles/choicecards.css'
import composerCss from './styles/composer.css'
import confirmCss from './styles/confirm.css'
import copyboxCss from './styles/copybox.css'
import coverCardCss from './styles/cover-card.css'
import datefieldCss from './styles/datefield.css'
import daterangeCss from './styles/daterange.css'
import dayrowsCss from './styles/dayrows.css'
import decisionCss from './styles/decision.css'
import dialCss from './styles/dial.css'
import diffCss from './styles/diff.css'
import factCss from './styles/fact.css'
import filterchipCss from './styles/filterchip.css'
import foldercardCss from './styles/foldercard.css'
import formsCss from './styles/forms.css'
import hrdayCss from './styles/hrday.css'
import imagepickerCss from './styles/imagepicker.css'
import inboxCss from './styles/inbox.css'
import kpiCss from './styles/kpi.css'
import landingCss from './styles/landing.css'
import ledgerCss from './styles/ledger.css'
import lightboxCss from './styles/lightbox.css'
import linkbtnCss from './styles/linkbtn.css'
import livestepsCss from './styles/livesteps.css'
import menuCss from './styles/menu.css'
import messageActionsCss from './styles/message-actions.css'
import modalCss from './styles/modal.css'
import monitorCss from './styles/monitor.css'
import otpCss from './styles/otp.css'
import peopleCss from './styles/people.css'
import pricingCss from './styles/pricing.css'
import productCss from './styles/product.css'
import questionDotsCss from './styles/question-dots.css'
import queueCss from './styles/queue.css'
import quizQuestionCss from './styles/quiz-question.css'
import recapCss from './styles/recap.css'
import sensortileCss from './styles/sensortile.css'
import sentencecompareCss from './styles/sentencecompare.css'
import sheetCss from './styles/sheet.css'
import siteHeaderMenuCss from './styles/site-header-menu.css'
import sleepbarCss from './styles/sleepbar.css'
import starsCss from './styles/stars.css'
import stepperCss from './styles/stepper.css'
import strikeSwapCss from './styles/strike-swap.css'
import tabsCss from './styles/tabs.css'
import thinkingCss from './styles/thinking.css'
import toastCss from './styles/toast.css'
import toolcallCss from './styles/toolcall.css'
import uploadtrayCss from './styles/uploadtray.css'
import usageCss from './styles/usage.css'
import v3BandchartCss from './styles/v3-bandchart.css'
import v3BaseCss from './styles/v3-base.css'
import v3GaugeCss from './styles/v3-gauge.css'
import v3GaugetrioCss from './styles/v3-gaugetrio.css'
import v3LivepillCss from './styles/v3-livepill.css'
import v3MetricrowCss from './styles/v3-metricrow.css'
import v3SensorpageCss from './styles/v3-sensorpage.css'
import v3StatuslineCss from './styles/v3-statusline.css'
import v3WeekbarsCss from './styles/v3-weekbars.css'
import workeditCss from './styles/workedit.css'
import workgalleryCss from './styles/workgallery.css'
import yaraArtCss from './styles/yara-art.css'
import yaraBaseCss from './styles/yara-base.css'
import yaraCardsCss from './styles/yara-cards.css'
import yaraNavCss from './styles/yara-nav.css'

export const panelStyles = `@layer ab-affect { ${[
  approvalCss, bellCss, blurswapCss, bookCardCss, bookCss,
  breadcrumbCss, breakdownCss, cardsCss, certificateCss, changeCss,
  chatCss, choicecardsCss, composerCss, confirmCss, copyboxCss,
  coverCardCss, datefieldCss, daterangeCss, dayrowsCss, decisionCss,
  dialCss, diffCss, factCss, filterchipCss, foldercardCss,
  formsCss, hrdayCss, imagepickerCss, inboxCss, kpiCss,
  landingCss, ledgerCss, lightboxCss, linkbtnCss, livestepsCss,
  menuCss, messageActionsCss, modalCss, monitorCss, otpCss,
  peopleCss, pricingCss, productCss, questionDotsCss, queueCss,
  quizQuestionCss, recapCss, sensortileCss, sentencecompareCss, sheetCss,
  siteHeaderMenuCss, sleepbarCss, starsCss, stepperCss, strikeSwapCss,
  tabsCss, thinkingCss, toastCss, toolcallCss, uploadtrayCss,
  usageCss, v3BandchartCss, v3BaseCss, v3GaugeCss, v3GaugetrioCss,
  v3LivepillCss, v3MetricrowCss, v3SensorpageCss, v3StatuslineCss, v3WeekbarsCss,
  workeditCss, workgalleryCss, yaraArtCss, yaraBaseCss, yaraCardsCss,
  yaraNavCss,
].join('\n').replaceAll(':where(.ab-root)', ':where(:scope)')} }`
