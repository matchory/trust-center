#!/usr/bin/perl
# Runs a command that cannot open a netlink socket. Chromium learns of new and removed network
# interfaces from one, drops requests at each (ERR_NETWORK_CHANGED), and has no switch for it.
use strict;
use warnings;
use POSIX ();

# The numbers of prctl(2) and socket(2).
my %syscalls = (x86_64 => [157, 41], aarch64 => [167, 198]);
my $machine = (POSIX::uname())[4];
my ($prctl, $socket) = @{ $syscalls{$machine} or die "no-netlink: not for $machine\n" };

my ($LOAD, $JUMP_IF_EQUAL, $RETURN) = (0x20, 0x15, 0x06);
my ($ALLOW, $FAIL) = (0x7fff0000, 0x00050000);
my ($AF_NETLINK, $NUMBER, $FIRST_ARGUMENT) = (16, 0, 16);
my @filter = (
	[$LOAD, 0, 0, $NUMBER],
	[$JUMP_IF_EQUAL, 0, 3, $socket],
	[$LOAD, 0, 0, $FIRST_ARGUMENT],
	[$JUMP_IF_EQUAL, 0, 1, $AF_NETLINK],
	[$RETURN, 0, 0, $FAIL | POSIX::EAFNOSUPPORT()],
	[$RETURN, 0, 0, $ALLOW],
);
my $code = join '', map { pack 'SCCL', @$_ } @filter;
my $program = pack 'S x![P] P', scalar @filter, $code;

my ($PR_SET_NO_NEW_PRIVS, $PR_SET_SECCOMP, $SECCOMP_MODE_FILTER) = (38, 22, 2);
syscall($prctl, $PR_SET_NO_NEW_PRIVS, 1, 0, 0, 0) == 0 or die "no-netlink: $!\n";
syscall($prctl, $PR_SET_SECCOMP, $SECCOMP_MODE_FILTER, $program, 0, 0) == 0
	or die "no-netlink: $!\n";
exec { $ARGV[0] } @ARGV or die "no-netlink: $ARGV[0]: $!\n";
