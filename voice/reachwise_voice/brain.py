"""The reasoning side is behind one method: `reply(text, unsure)` yields text as it is produced.
`Reachwise` uses the existing assistant API, so objectives, research, memory and approvals all keep working."""
import asyncio
import json
import threading
import urllib.request
import uuid


class Reachwise:
    def __init__(self, base='http://127.0.0.1:3000', token='local', conversation_id=None, on_event=None):
        self.base, self.token, self.conversation_id, self.on_event = base.rstrip('/'), token, conversation_id, on_event

    def _request(self, path, body=None):
        return urllib.request.Request(f'{self.base}/api{path}', data=None if body is None else json.dumps(body).encode(),
                                      headers={'Authorization': f'Bearer {self.token}', 'Content-Type': 'application/json'})

    def _ensure_conversation(self):
        if not self.conversation_id:
            with urllib.request.urlopen(self._request('/brain/conversations', {}), timeout=10) as r:
                self.conversation_id = json.load(r)['id']
        return self.conversation_id

    async def reply(self, text, unsure=()):
        loop, queue, stop = asyncio.get_running_loop(), asyncio.Queue(), threading.Event()
        put = lambda item: loop.call_soon_threadsafe(queue.put_nowait, item)
        if unsure:
            text = f'{text}\n(Spoken input. These words were hard to hear, so confirm before relying on them: {", ".join(unsure)})'
        holder = {}

        def run():
            try:
                cid = self._ensure_conversation()
                for attempt in range(6):
                    if stop.is_set():
                        return
                    try:
                        holder['r'] = urllib.request.urlopen(self._request(f'/brain/conversations/{cid}/turn', {'text': text[:2000], 'turn_id': str(uuid.uuid4())}), timeout=120)
                        break
                    except urllib.error.HTTPError as e:
                        if e.code != 409 or attempt == 5:  # 409: the interrupted turn is still closing
                            raise RuntimeError(json.load(e).get('error', f'HTTP {e.code}')) from None
                        stop.wait(0.3)
                event = None
                for raw in holder['r']:
                    if stop.is_set():
                        break
                    line = raw.decode().rstrip('\n')
                    if line.startswith('event: '):
                        event = line[7:]
                    elif line.startswith('data: '):
                        data = json.loads(line[6:])
                        put((event, data))
            except Exception as e:
                if not stop.is_set():
                    put(('error', {'message': str(e)}))
            finally:
                if holder.get('r'):
                    holder['r'].close()
                put(None)

        threading.Thread(target=run, daemon=True).start()
        try:
            while (item := await queue.get()) is not None:
                event, data = item
                if self.on_event and event != 'delta':
                    await self.on_event(event, data)
                if event == 'delta':
                    yield data['text']
                elif event == 'error':
                    raise RuntimeError(data.get('message', 'the assistant failed'))
        finally:
            stop.set()
            response = holder.get('r')
            if response and response.fp:  # closing the socket tells the server the turn was interrupted
                try:
                    response.fp.raw._sock.shutdown(2)
                except (OSError, AttributeError):
                    pass
