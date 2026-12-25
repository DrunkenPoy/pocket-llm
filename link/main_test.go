package main

import (
	"context"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strconv"
	"testing"

	"tailscale.com/ipn/ipnstate"
	"tailscale.com/tailcfg"
)

func TestProxy(t *testing.T) {
	var got *http.Request
	back := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { got = r; io.WriteString(w, "ok") }))
	defer back.Close()
	u, _ := url.Parse(back.URL)
	port, _ := strconv.Atoi(u.Port())
	const domain = "pocket.example.ts.net"
	call := func(host string, id tailcfg.UserID, err error) int {
		got = nil
		h := proxy(domain, port, 7, func(context.Context, string) (tailcfg.UserID, error) { return id, err })
		r := httptest.NewRequest("GET", "http://"+host+"/api/state", nil)
		r.Header.Set("X-Forwarded-For", "127.0.0.1")
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		return w.Code
	}
	if c := call(domain, 7, nil); c != 200 || got == nil || got.Host != domain {
		t.Fatalf("같은 계정의 요청이 막혔다: %d", c)
	}
	if f := got.Header.Get("X-Forwarded-For"); f == "" || f == "127.0.0.1" {
		t.Fatalf("다른 기기에서 왔다는 표시가 잘못됐다: %q", f)
	}
	for _, c := range []struct {
		host string
		id   tailcfg.UserID
		err  error
	}{{"localhost", 7, nil}, {"127.0.0.1:8787", 7, nil}, {domain, 8, nil}, {domain, 0, nil}, {domain, 7, errors.New("모름")}} {
		if code := call(c.host, c.id, c.err); code != 403 || got != nil {
			t.Errorf("막아야 할 요청이 지나갔다: %+v → %d", c, code)
		}
	}
	back.Close()
	if c := call(domain, 7, nil); c != 502 {
		t.Errorf("서버가 꺼졌을 때 502여야 한다: %d", c)
	}
}

func TestDescribe(t *testing.T) {
	on := &ipnstate.TailnetStatus{MagicDNSEnabled: true}
	for _, c := range []struct {
		st    ipnstate.Status
		state string
		ok    bool
	}{
		{ipnstate.Status{BackendState: "NoState"}, "starting", false},
		{ipnstate.Status{BackendState: "NeedsLogin"}, "starting", false},
		{ipnstate.Status{BackendState: "NeedsLogin", AuthURL: "https://login.tailscale.com/a/x"}, "login", false},
		{ipnstate.Status{BackendState: "NeedsMachineAuth"}, "approval", false},
		{ipnstate.Status{BackendState: "Running", Self: &ipnstate.PeerStatus{}, CurrentTailnet: on}, "https", false},
		{ipnstate.Status{BackendState: "Running", Self: &ipnstate.PeerStatus{}, CurrentTailnet: on, CertDomains: []string{"a.ts.net"}}, "cert", true},
	} {
		if e, ok := describe(&c.st); e.State != c.state || ok != c.ok {
			t.Errorf("%s: %+v %v", c.st.BackendState, e, ok)
		}
	}
}
