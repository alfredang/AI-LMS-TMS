import { basicHash, validateBasicClass, type BasicCalendarClass, type BasicSession } from './basicClassCalendar';
import { mmsTeachingDates } from './courseInfoRefresh';
import { calendarCourseTitle } from './ssgCalendarSchedule';
import type { MmsCalendarReceipt } from './mmsRegistrationFeed';

export const supportedCalendarCode = (code: string) => /^(?:TGS-[A-Z0-9-]+|C[A-Z0-9-]+|P\d+|TPG-[A-Z0-9-]+|K\d+)$/.test(code);
export const bookingClassKey = (code: string, title: string, start: string) => `class:${basicHash([code.toUpperCase(),calendarCourseTitle(title),start])}`;
const validDate = (value: unknown): value is string => typeof value==='string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
  && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0,10)===value;
const validTime = (value: string) => /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value);

export function pendingFundedCalendar(booking: {
  courseCode: string; title: string; startDate: string; endDate?: string | null; email: string | null;
}): BasicCalendarClass {
  const { courseCode, title, startDate } = booking;
  const endDate = validDate(booking.endDate) && booking.endDate >= startDate ? booking.endDate : startDate;
  const input: BasicCalendarClass = {
    key: bookingClassKey(courseCode, title, startDate), classStartDate: startDate,
    registrationFirst: true, courseCode, title, attendees: booking.email === null ? [] : [booking.email.trim().toLowerCase()],
    sessions: [{ key: startDate, date: startDate, endDate, allDay: true,
      startTime: '', endTime: '', mode: 'Unspecified', venue: '' }],
    warnings: ['ssg_schedule_pending'],
  };
  validateBasicClass(input);
  return input;
}

/** Invite the supplied booking address, including a buyer booking multiple seats. */
export function mmsBookingAttendee(receipt: MmsCalendarReceipt): string {
  if (!supportedCalendarCode(receipt.courseCode)) throw new Error('unsupported_course_code');
  const email=receipt.person.email?.trim().toLowerCase();
  if (!email || !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(email) || email.length>254) throw new Error('valid_booking_email_required');
  return email;
}

/** A transfer's current assignment supersedes its original booking dates. */
export function currentMmsBooking(receipt: MmsCalendarReceipt): MmsCalendarReceipt {
  const assignment=receipt.facts.currentAssignment;
  if (!assignment || typeof assignment!=='object' || !('schedule' in assignment)) return receipt;
  const schedule=(assignment as {schedule?: Record<string,unknown>}).schedule;
  if (!schedule || !validDate(schedule.startDate)) return receipt;
  const stamp=(value:unknown)=>typeof value==='string' && Number.isFinite(Date.parse(value))
    ?new Date(value).toLocaleString('sv-SE',{timeZone:'Asia/Singapore'}).replace(' ','T')+'+08:00':'';
  const sessions=Array.isArray(schedule.sessions)?schedule.sessions.filter(row=>row && typeof row==='object').map(row=>({
    startAt:stamp(row.startAt),endAt:stamp(row.endAt),deliveryMode:String(row.deliveryMode || schedule.deliveryMode || ''),venue:typeof row.venue==='string'?row.venue:null})):[];
  return {...receipt,startDate:schedule.startDate,endDate:validDate(schedule.endDate)?schedule.endDate:schedule.startDate,
    externalRunId:null,nativeClass:null,sessions,facts:{...receipt.facts,
      courseDateLabel:schedule.startDate===schedule.endDate?schedule.startDate:undefined,
      courseStartTime:typeof schedule.startTime==='string'?schedule.startTime:undefined,
      courseEndTime:typeof schedule.endTime==='string'?schedule.endTime:undefined,
      courseTimeLabel:`${schedule.startTime || 'Not supplied'} - ${schedule.endTime || 'Not supplied'}`,
      deliveryLabels:{'Mode of Training':String(schedule.deliveryMode || schedule.mode || '')}}};
}

/** Best available booking schedule; ranges remain one provisional span, never invented teaching days. */
export function mmsBookingClass(original: MmsCalendarReceipt, _scope: string, physicalVenue: string): BasicCalendarClass {
  const receipt=currentMmsBooking(original), attendee=mmsBookingAttendee(receipt);
  if (!validDate(receipt.startDate)) throw new Error('booking_start_date_required');
  const end=validDate(receipt.endDate) && receipt.endDate>=receipt.startDate?receipt.endDate:receipt.startDate;
  const warnings=[...receipt.issues];
  if (Number(receipt.facts.quantity)!==1) warnings.push('group_booking_address_used');
  if (receipt.facts.currentAssignment) warnings.push('current_transfer_assignment_used');
  const labels=(receipt.facts.deliveryLabels || {}) as Record<string,string>;
  const modes=new Set([...Object.values(labels),...receipt.sessions.map(row=>row.deliveryMode)].flatMap(value=>/hybrid/i.test(value)?['Hybrid']:/virtual|online|zoom/i.test(value)?['Virtual']:/physical|classroom|face.to.face/i.test(value)?['Physical']:[]));
  const mode: BasicSession['mode']=modes.size===1?[...modes][0] as BasicSession['mode']:'Unspecified';
  if (modes.size!==1) warnings.push('delivery_mode_for_human_review');
  const venue=labels.Venue || labels['Training Venue'] || labels.Location || physicalVenue;
  const usable=receipt.sessions.filter(row=>typeof row.startAt==='string' && typeof row.endAt==='string'
    && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00\+08:00$/.test(row.startAt) && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00\+08:00$/.test(row.endAt)
    && validDate(row.startAt.slice(0,10)) && row.startAt.slice(0,10)===row.endAt.slice(0,10)
    && validTime(row.startAt.slice(11,16)) && validTime(row.endAt.slice(11,16)) && row.endAt>row.startAt);
  let sessions: BasicSession[];
  if (usable.length && usable.length===receipt.sessions.length && usable[0].startAt.slice(0,10)===receipt.startDate) {
    const days=new Map<string,BasicSession>();
    for (const row of usable) {
      const date=row.startAt.slice(0,10), old=days.get(date), start=row.startAt.slice(11,16), finish=row.endAt.slice(11,16);
      days.set(date,{key:date,date,startTime:old && old.startTime<start?old.startTime:start,
        endTime:old && old.endTime>finish?old.endTime:finish,mode,venue:row.venue || venue});
    }
    sessions=[...days.values()].sort((a,b)=>a.date.localeCompare(b.date));
  } else {
    const dates=mmsTeachingDates(receipt.startDate===end?null:receipt.facts.courseDateLabel,receipt.startDate,end);
    const start=(receipt.facts.courseStartTime || '').slice(0,5), finish=(receipt.facts.courseEndTime || '').slice(0,5);
    const allDay=!validTime(start) || !validTime(finish) || finish<=start;
    if (allDay) warnings.push('booking_hours_missing_all_day_event');
    if (!dates) warnings.push('booking_date_range_for_human_review');
    sessions=(dates || [receipt.startDate]).map(date=>({key:date,date,startTime:allDay?'':start,endTime:allDay?'':finish,
      ...(!dates && end!==date?{endDate:end}:{}),...(allDay?{allDay:true}:{}),mode,venue}));
  }
  const input: BasicCalendarClass={key:bookingClassKey(receipt.courseCode,receipt.courseTitle,receipt.startDate),classStartDate:receipt.startDate,
    registrationFirst:true,courseCode:receipt.courseCode,title:receipt.courseTitle,sessions,attendees:[attendee],
    mmsClassId:receipt.nativeClass?.classId && /^(?:C|[A-Z]{2})\d{6,}$/.test(receipt.nativeClass.classId)?receipt.nativeClass.classId:undefined,
    existingEventId:receipt.nativeClass?.eventId || undefined,warnings:[...new Set(warnings)],
    bookingDetails:`Booking schedule: ${receipt.facts.courseDateLabel || `${receipt.startDate} to ${end}`}\nBooking time: ${receipt.facts.courseTimeLabel || `${receipt.facts.courseStartTime || 'Not supplied'} - ${receipt.facts.courseEndTime || 'Not supplied'}`}\nBooking delivery: ${Object.values(labels).join('; ') || 'For TIA arrangement'}`};
  const assignment=receipt.facts.currentAssignment as {schedule?:{meetingUrl?:unknown}} | undefined;
  if(typeof assignment?.schedule?.meetingUrl==='string' && /^https:\/\/\S+$/.test(assignment.schedule.meetingUrl))input.bookingDetails+=`\nBooking meeting link: ${assignment.schedule.meetingUrl}`;
  validateBasicClass(input);
  return input;
}
