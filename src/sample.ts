const SAMPLE = `1
00:00:01,000 --> 00:00:03,000
www.titlovi.com

2
00:00:05,000 --> 00:00:07,200
- Did you lock the door?
- I thought you had the key.

3
00:00:07,220 --> 00:00:08,100
Then someone else has been inside the house.

4
00:00:10,500 --> 00:00:13,500
Look at the table, there were two cups here when we left this morning.

5
00:00:15,000 --> 00:00:16,000
- And now?
- Now there are three.

6
00:00:18,000 --> 00:00:19,000
Don't touch anything until the police get here.

7
00:00:22,000 --> 00:00:24,000
<i>The kettle is still warm.</i>

8
00:00:26,000 --> 00:00:28,500
Whoever it was, they never left.
`;

export function createSampleFile(): File {
  return new File([SAMPLE], "Sample.Movie.srt");
}
