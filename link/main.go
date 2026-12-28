// 휴대폰 연결 프로그램. 이 컴퓨터를 Tailscale의 기기 하나로 등록하고, 들어온 HTTPS 요청을 포켓LLM 서버로만 넘긴다.
//
//	pocket-link -dir <상태 폴더> -port <포켓LLM 서버 포트>
//
// Tailscale 앱을 따로 깔지 않아도 되고 관리자 암호도 필요 없다(tsnet: 프로그램 안에 든 Tailscale).
// 443번(HTTPS)과 80번(HTTPS로 넘겨주기)만 듣기 때문에, 이 컴퓨터의 다른 포트는 테일넷에 보이지 않는다.
// 진행 상황은 한 줄에 하나씩 JSON으로 표준 출력에 쓰고, 표준 입력이 닫히면(서버가 꺼지면) 끝난다. "logout" 줄을 받으면 이 기기의 등록을 푼다.
package main

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"log"
	"net"
	"net/http"
	"net/http/httputil"
	"net/url"
	"os"
	"strings"
	"sync"
	"time"

	"tailscale.com/client/local"
	"tailscale.com/envknob"
	"tailscale.com/ipn"
	"tailscale.com/ipn/ipnstate"
	"tailscale.com/tailcfg"
	"tailscale.com/tsnet"
)

// 화면에 알릴 상태.
//
//	starting  연결 준비 중
//	login     Url을 열어 Tailscale에 로그인해야 한다
//	approval  Tailscale 관리자가 이 기기를 승인해야 한다
//	https     Url을 열어 HTTPS를 켜야 한다(테일넷마다 한 번)
//	cert      인증서를 받는 중
//	ready     Url로 접속할 수 있다
//	error     Error에 이유가 있다(스스로 다시 시도한다)
type event struct {
	State string `json:"state"`
	Url   string `json:"url,omitempty"`
	User  string `json:"user,omitempty"`
	Error string `json:"error,omitempty"`
}

var (
	outMu sync.Mutex
	last  event
)

func emit(e event) {
	outMu.Lock()
	defer outMu.Unlock()
	if e == last {
		return
	}
	last = e
	b, _ := json.Marshal(e)
	fmt.Println(string(b))
}

func main() {
	dir := flag.String("dir", "", "상태를 저장할 폴더")
	port := flag.Int("port", 8787, "포켓LLM 서버 포트")
	name := flag.String("hostname", "pocket-llm", "테일넷에서 쓸 기기 이름")
	flag.Parse()
	log.SetFlags(log.LstdFlags | log.LUTC)
	if *dir == "" || *port < 1 || *port > 65535 {
		log.Fatal("사용법: pocket-link -dir <폴더> -port <포트>")
	}
	// tsnet은 기본으로 진단 기록을 Tailscale 회사 서버에 보낸다. 끈다.
	envknob.SetNoLogsNoSupport()

	if err := os.MkdirAll(*dir, 0o700); err != nil {
		log.Fatal(err)
	}
	srv := &tsnet.Server{Dir: *dir, Hostname: *name, UserLogf: func(string, ...any) {}}
	emit(event{State: "starting"})
	if err := srv.Start(); err != nil {
		emit(event{State: "error", Error: err.Error()})
		log.Fatal(err)
	}
	lc, err := srv.LocalClient()
	if err != nil {
		log.Fatal(err)
	}
	go watchStdin(srv, lc)

	domain, self := waitReady(lc)
	ln, err := srv.ListenTLS("tcp", ":443")
	if err != nil {
		emit(event{State: "error", Error: err.Error()})
		log.Fatal(err)
	}
	if plain, err := srv.Listen("tcp", ":80"); err == nil {
		redirect := &http.Server{ReadHeaderTimeout: 20 * time.Second, ReadTimeout: 30 * time.Second, WriteTimeout: 30 * time.Second, Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			http.Redirect(w, r, "https://"+domain+r.URL.RequestURI(), http.StatusFound)
		})}
		go redirect.Serve(plain)
	}
	whois := func(ctx context.Context, addr string) (tailcfg.UserID, error) {
		who, err := lc.WhoIs(ctx, addr)
		if err != nil {
			return 0, err
		}
		if who.UserProfile == nil || who.Node == nil || who.Node.IsTagged() {
			return 0, nil
		}
		return who.UserProfile.ID, nil
	}
	go keepReporting(lc, domain)
	hs := &http.Server{Handler: proxy(domain, *port, self, whois), ReadHeaderTimeout: 20 * time.Second}
	log.Fatal(hs.Serve(ln))
}

// 부모(포켓LLM 서버)가 꺼지면 표준 입력이 닫힌다. 혼자 남아 돌지 않게 함께 끝낸다.
func watchStdin(srv *tsnet.Server, lc *local.Client) {
	in := bufio.NewScanner(os.Stdin)
	for in.Scan() {
		if strings.TrimSpace(in.Text()) == "logout" {
			ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
			if err := lc.Logout(ctx); err != nil {
				log.Print("logout: ", err)
			}
			cancel()
			break
		}
	}
	srv.Close()
	os.Exit(0)
}

// 로그인, 승인, HTTPS 켜기가 끝날 때까지 상태를 알리며 기다린다. 이 기기의 주소와 로그인한 사용자를 돌려준다.
func waitReady(lc *local.Client) (string, tailcfg.UserID) {
	var asked time.Time
	var enable string
	for ; ; time.Sleep(time.Second) {
		ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
		st, err := lc.StatusWithoutPeers(ctx)
		if err != nil {
			cancel()
			emit(event{State: "error", Error: err.Error()})
			continue
		}
		e, ok := describe(st)
		if e.State == "https" {
			// 켜는 주소는 자주 물어보지 않는다.
			if enable == "" || time.Since(asked) > 5*time.Minute {
				asked = time.Now()
				if q, err := lc.QueryFeature(ctx, "serve"); err != nil {
					log.Print("query feature: ", err)
				} else if q.URL != "" {
					enable = q.URL
				}
			}
			e.Url = enable
			if e.Url == "" {
				e.Url = "https://login.tailscale.com/admin/dns"
			}
		}
		cancel()
		emit(e)
		if !ok {
			continue
		}
		domain := st.CertDomains[0]
		// 인증서를 미리 받아 둔다. 처음에는 몇십 초 걸릴 수 있어서, 휴대폰이 접속한 뒤에 받으면 화면이 멈춘 것처럼 보인다.
		cctx, ccancel := context.WithTimeout(context.Background(), 2*time.Minute)
		_, _, err = lc.CertPair(cctx, domain)
		ccancel()
		if err != nil {
			log.Print("cert: ", err)
			emit(event{State: "error", Error: "인증서를 받지 못했습니다. 잠시 뒤에 다시 시도합니다."})
			time.Sleep(15 * time.Second)
			continue
		}
		return domain, st.Self.UserID
	}
}

// Tailscale의 상태를 화면에 알릴 상태로 바꾼다. 접속을 받을 준비가 됐으면 true.
func describe(st *ipnstate.Status) (event, bool) {
	switch st.BackendState {
	case ipn.NeedsLogin.String():
		if st.AuthURL == "" {
			return event{State: "starting"}, false
		}
		return event{State: "login", Url: st.AuthURL}, false
	case ipn.NeedsMachineAuth.String():
		return event{State: "approval", Url: "https://login.tailscale.com/admin/machines"}, false
	case ipn.Running.String():
		if st.Self == nil || st.CurrentTailnet == nil {
			return event{State: "starting"}, false
		}
		if !st.CurrentTailnet.MagicDNSEnabled || len(st.CertDomains) == 0 {
			return event{State: "https"}, false
		}
		return event{State: "cert"}, true
	}
	return event{State: "starting"}, false
}

// 준비가 끝난 뒤에도 로그인이 풀리거나 하면 화면에 알린다.
func keepReporting(lc *local.Client, domain string) {
	for ; ; time.Sleep(5 * time.Second) {
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		st, err := lc.StatusWithoutPeers(ctx)
		cancel()
		if err != nil {
			continue
		}
		e, ok := describe(st)
		if ok {
			e = event{State: "ready", Url: "https://" + domain}
			if st.Self != nil {
				e.User = st.User[st.Self.UserID].LoginName
			}
		}
		emit(e)
	}
}

// 이 앱에는 로그인이 없다. 그래서 같은 Tailscale 계정으로 로그인한 기기의 요청만 넘긴다(테일넷을 함께 쓰는 다른 사람은 막는다).
func proxy(domain string, port int, owner tailcfg.UserID, whois func(context.Context, string) (tailcfg.UserID, error)) http.Handler {
	target := &url.URL{Scheme: "http", Host: fmt.Sprintf("127.0.0.1:%d", port)}
	rp := &httputil.ReverseProxy{
		FlushInterval: -1, // 답변이 만들어지는 대로 바로 보낸다
		Rewrite: func(r *httputil.ProxyRequest) {
			r.SetURL(target)
			r.Out.Host = domain
			r.SetXForwarded() // 서버는 이 표시를 보고 다른 기기에서 온 요청임을 안다
		},
		ErrorHandler: func(w http.ResponseWriter, _ *http.Request, err error) {
			if !errors.Is(err, context.Canceled) {
				log.Print("proxy: ", err)
			}
			w.WriteHeader(http.StatusBadGateway)
		},
	}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		host := r.Host
		if h, _, err := net.SplitHostPort(host); err == nil {
			host = h
		}
		// 주소를 localhost로 속여 보내면 서버가 이 컴퓨터에서 온 요청으로 여길 수 있다.
		if !strings.EqualFold(host, domain) {
			http.Error(w, "허용되지 않은 주소입니다.", http.StatusForbidden)
			return
		}
		id, err := whois(r.Context(), r.RemoteAddr)
		if err != nil || id == 0 || id != owner {
			http.Error(w, "이 포켓LLM은 같은 Tailscale 계정으로 로그인한 기기에서만 열 수 있습니다.", http.StatusForbidden)
			return
		}
		rp.ServeHTTP(w, r)
	})
}
