/** שגיאה עם קוד HTTP והודעה בעברית שמוצגת למשתמש */
export class HttpError extends Error {
  constructor(public status: number, message: string, public extra?: Record<string, unknown>) {
    super(message);
  }
}
