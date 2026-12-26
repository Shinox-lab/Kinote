/** For the people of a partner's client: Kinote cannot tell a customer's record from any other text, so it says so. */
export function CustomerRecordsNotice() {
  return (
    <p role="note" className="mb-5 rounded-md bg-warn-bg px-3 py-2 text-sm text-warn-text">
      Keep customer records out of here: no customer’s name, phone number, booking or health details. What you write here can be used to answer anyone who asks.
    </p>
  );
}
