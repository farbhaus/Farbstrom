# Farbstrom

**Private, real-time review sessions for color grading.**

Farbstrom brings your clients into the grading suite, wherever they are. They watch your picture live, with less than a second of delay, while everyone talks it through in the same room.

Guests open a link in their browser and type their name. There is nothing to install and no account to create.

## In the room

- **The picture comes first.** It reaches viewers exactly as you encoded it, never compressed a second time, and the interface stays out of its way.
- **Talk face to face.** Voice and video calls are built in, along with screen sharing.
- **Point at what you mean.** A shared pointer shows everyone the part of the frame you're discussing.
- **Check the signal.** Waveform, RGB parade and vectorscope are one click away.
- **Keep it together.** Chat and shared files stay with the room for the whole session.

**Room**

<table>
  <tr>
    <td><a href="https://github.com/user-attachments/assets/9d1fb03f-e668-470b-bc79-60429075d9c3"><img alt="chat-panel" width="380" src="https://github.com/user-attachments/assets/9d1fb03f-e668-470b-bc79-60429075d9c3" /></a></td>
    <td><a href="https://github.com/user-attachments/assets/42825c5e-74ab-4ddc-9766-92521728a5ab"><img alt="pointer" width="380" src="https://github.com/user-attachments/assets/42825c5e-74ab-4ddc-9766-92521728a5ab" /></a></td>
    <td><a href="https://github.com/user-attachments/assets/b0c6fcd8-9eef-488e-b477-1ac672b81e5f"><img alt="screen-sharing" width="380" src="https://github.com/user-attachments/assets/b0c6fcd8-9eef-488e-b477-1ac672b81e5f" /></a></td>
  </tr>
</table>

## Running your sessions

- **You decide who comes in.** Protect a room with a password, admit guests from a waiting room, and mute or remove anyone when you need to.
- **Plan ahead, change your mind.** Schedule rooms in advance and switch a stream from one room to another on the fly.
- **Make it yours.** Add your own logo and colors, so clients see your brand.
- **Stay in control.** Your sessions and files live on your own server, and sign-in can be secured with passkeys and two-factor authentication.

**Admin**

<table>
  <tr>
    <td><a href="https://github.com/user-attachments/assets/75f93a37-3234-43ed-9e7a-edef7aba7e43"><img alt="rooms-tab" width="380" src="https://github.com/user-attachments/assets/75f93a37-3234-43ed-9e7a-edef7aba7e43" /></a></td>
    <td><a href="https://github.com/user-attachments/assets/11e9322b-6616-4b10-aed0-cb023e6b458f"><img alt="stream-keys" width="380" src="https://github.com/user-attachments/assets/11e9322b-6616-4b10-aed0-cb023e6b458f" /></a></td>
    <td><a href="https://github.com/user-attachments/assets/83bb8a56-5211-4240-ba23-bfea723c6e0f"><img alt="files-tab" width="380" src="https://github.com/user-attachments/assets/83bb8a56-5211-4240-ba23-bfea723c6e0f" /></a></td>
  </tr>
  <tr>
     <td><a href="https://github.com/user-attachments/assets/03777288-18b9-4db5-bac8-d1b1ea994752"><img alt="branding" width="380" src="https://github.com/user-attachments/assets/03777288-18b9-4db5-bac8-d1b1ea994752" /></a></td>
    <td><a href="https://github.com/user-attachments/assets/056b105a-27e6-4863-a967-e611b96b7654"><img alt="dashboard" width="380" src="https://github.com/user-attachments/assets/056b105a-27e6-4863-a967-e611b96b7654" /></a></td>
    <td><a href="https://github.com/user-attachments/assets/e76b29db-188a-45a2-92b8-1361379b30bd"><img alt="settings" width="380" src="https://github.com/user-attachments/assets/e76b29db-188a-45a2-92b8-1361379b30bd" /></a></td>
  </tr>
</table>

## Farbcode and Farbplay

Two companion apps take your sessions beyond the browser:

- **[Farbcode](https://apps.farbhaus.pt/farbcode/)** sends the picture from your grading suite to a room, in HDR and with sub-second latency. For macOS and Linux.
- **[Farbplay](https://apps.farbhaus.pt/farbplay/)** plays a session in true HDR on a Mac, iPhone or iPad, or on a reference monitor.

Both work with Farbstrom servers whose domain is licensed for them. Your clients don't need a license to watch in Farbplay, and Farbstrom itself never needs one. See [how licensing works](https://docs.farbhaus.pt/farbstrom/licensing).

## Get Farbstrom

### Managed by us

Prefer not to run a server? Our managed solution gives you the complete setup: a Farbstrom server we run for you, with Farbcode and Farbplay licensed and ready to use.

Get in touch with [support@farbhaus.pt](mailto:support@farbhaus.pt) to find out more.

### Host it yourself

Farbstrom is free and open source. Install it on a fresh server with one command, using your own domain:

```bash
curl -fsSL https://raw.githubusercontent.com/farbhaus/Farbstrom/main/install.sh | bash -s -- stream.yourdomain.com
```

Or try it on your own computer (needs Docker):

```bash
git clone https://github.com/farbhaus/Farbstrom && cd Farbstrom && sudo ./deploy.sh localhost
```

The [deployment guide](docs/DEPLOYMENT.md) covers everything else.

## Learn more

The [user manual](https://docs.farbhaus.pt/farbstrom/) walks you through getting started, running rooms and setting up your encoder.

## License

Farbstrom is licensed under the GNU Affero General Public License v3.0 (AGPL-3.0), see [LICENSE](LICENSE). You're free to use, study, modify, and self-host it, but if you run a modified version as a network service you have to make your modified source available to its users.

Contributions are accepted under the same license via the Developer Certificate of Origin, see [CONTRIBUTING.md](docs/CONTRIBUTING.md). Dependency attributions are in [THIRD_PARTY_NOTICES.md](docs/THIRD_PARTY_NOTICES.md).

## Acknowledgements

Farbstrom is built on these open-source projects. Thank you to everyone who works on them.

- [OvenMediaEngine](https://github.com/OvenMediaLabs/OvenMediaEngine) (AGPL-3.0)
- [OvenPlayer](https://github.com/OvenMediaLabs/OvenPlayer) (MIT)
- [LiveKit](https://github.com/livekit/livekit) (Apache-2.0)
- [Caddy](https://github.com/caddyserver/caddy) (Apache-2.0)
- [Valkey](https://github.com/valkey-io/valkey) (BSD-3-Clause)
- [Axum](https://github.com/tokio-rs/axum) (MIT)
- [hls.js](https://github.com/video-dev/hls.js) (Apache-2.0)

The Rust libraries it uses are listed in [THIRD_PARTY_NOTICES.md](docs/THIRD_PARTY_NOTICES.md).
