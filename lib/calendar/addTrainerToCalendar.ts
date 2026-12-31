/** Compatibility response for the retired standalone trainer sync endpoint. */
export async function addTrainerToCalendar(_courseRunId: string, _trainerEmail: string) {
  return { success: false, addedCount: 0, message: 'Google Calendar follows saved Admin Calendar changes.' };
}
